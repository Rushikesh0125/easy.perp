/* Phoenix Perps adapter: turns an easy.perp trade (USD amounts, prices) into Phoenix instructions the user's
   wallet signs, and reads a trader's account back in the same terms. Built on the official Rise SDK; runs in
   Workers. Cross margin (subaccount 0): the trader's deposit backs every position, so an open can carry its own
   deposit in the same transaction. See NOTES.md for what was checked on mainnet. */
import {
  createPhoenixClient,
  decodeConditionalOrderCollection,
  decodeTrader,
  deriveTraderAddresses,
  Direction,
  OrderFlags,
  Side,
} from "@ellipsis-labs/rise";
import { AccountRole, type Address, address, createSolanaRpc, getBase64Encoder, type Instruction } from "@solana/kit";

export const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih" as Address;
/** Ember wraps wallet USDC into Phoenix's collateral token on deposit (and back on withdraw). */
export const EMBER_PROGRAM = "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy" as Address;
export const PHOENIX_API = "https://perp-api.phoenix.trade";
export const MARKETS = ["SOL", "ETH", "BTC"] as const;
export type MarketSym = (typeof MARKETS)[number];
export type Dir = "up" | "down";

export type PhoenixClient = ReturnType<typeof createPhoenixClient>;
/* Workers can't settle a promise in a request other than the one that created it ("This promise was created by a
   request that has since ended"). So nothing pending is shared between requests: only finished results are kept. */
const newClient = (rpcUrl: string) => createPhoenixClient({ apiUrl: PHOENIX_API, rpcUrl, ws: false });
let cached: { rpcUrl: string; client: PhoenixClient } | null = null;
let loaded: { rpcUrl: string; client: PhoenixClient } | null = null;
/** A client for API reads (no exchange metadata needed). Reuses the loaded client when there is one. */
export function phoenixClient(rpcUrl: string): PhoenixClient {
  if (loaded?.rpcUrl === rpcUrl) return loaded.client;
  if (cached?.rpcUrl !== rpcUrl) cached = { rpcUrl, client: newClient(rpcUrl) };
  return cached.client;
}
/** A client with exchange metadata loaded (about 2.5 s cold), kept per isolate once loaded. The load runs in this
 *  request on a fresh client, never on one another request started. */
async function ready(rpcUrl: string) {
  if (loaded?.rpcUrl === rpcUrl) return loaded.client;
  const client = newClient(rpcUrl);
  await client.exchange.ready();
  loaded = { rpcUrl, client };
  return client;
}

const toUsdcAtoms = (usd: number) => BigInt(Math.round(usd * 1e6));
const fromAtoms = (v: string | number | bigint | null | undefined, decimals = 6) => Number(v ?? 0) / 10 ** decimals;
/** Base units (e.g. SOL) for a USD size at a price, rounded down to the market's lot. */
export function baseUnits(sizeUsd: number, price: number, lotDecimals: number) {
  const f = 10 ** lotDecimals;
  return (Math.floor((sizeUsd / price) * f) / f).toFixed(lotDecimals);
}

/* ---------- reading an account ---------- */

export interface PhxPosition {
  sym: string;
  dir: Dir;
  /** Size in base units (always positive). */
  size: number;
  entry: number;
  sizeUsd: number;
  liq: number | null;
  upnl: number | null;
  funding: number;
  stop: number | null;
  target: number | null;
}
export interface PhxOrder {
  sym: string;
  dir: Dir;
  price: number;
  size: number;
  reduceOnly: boolean;
  id: string;
}
export interface PhxAccount {
  registered: boolean;
  /** USDC collateral (before open-position P&L). */
  collateral: number;
  /** Collateral plus unrealised P&L. */
  equity: number;
  withdrawable: number;
  positions: PhxPosition[];
  /** Resting limit orders that open a position ("wait for dip"). Reduce-only exits are on the positions. */
  orders: PhxOrder[];
  riskState: string | null;
}

type Money = { value?: number; decimals?: number } | undefined;
const money = (m: Money) => (m && typeof m.value === "number" ? m.value / 10 ** (m.decimals ?? 6) : null);

export async function readAccount(rpcUrl: string, authority: string): Promise<PhxAccount> {
  const c = await ready(rpcUrl);
  const snap = (await c.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 } as never)) as any;
  const sub = (snap?.snapshot?.subaccounts ?? []).find((s: any) => s.subaccountIndex === 0);
  if (!sub) return { registered: false, collateral: 0, equity: 0, withdrawable: 0, positions: [], orders: [], riskState: null };
  const dec = await lotDecimals(c);
  const lotDec = (sym: string) => dec?.[sym] ?? 2;
  const m = sub.margin ?? {};
  // Trigger prices come in ticks; convert with each market's tick size.
  const tick = Object.fromEntries(await Promise.all(MARKETS.map(async (s) => [s, await usdPerTick(c, s)] as const)));
  const positions: PhxPosition[] = (sub.positions ?? [])
    .filter((p: any) => Number(p.basePositionLots) !== 0)
    .map((p: any) => {
      const lots = Number(p.basePositionLots);
      const size = Math.abs(lots) / 10 ** lotDec(p.symbol);
      const entry = Number(p.entryPriceUsd);
      const pm = m.positions?.[p.symbol];
      const liqRaw = money(pm?.liquidationPrice);
      const trig = (list: any[]) => {
        const t = list?.find((x) => x.status !== "cancelled")?.trigger;
        return t && tick[p.symbol] ? Number(t.triggerPriceTicks) * tick[p.symbol] : null;
      };
      return {
        sym: p.symbol,
        dir: lots > 0 ? "up" : "down",
        size,
        entry,
        sizeUsd: size * entry,
        liq: liqRaw && liqRaw > 0 ? liqRaw : null,
        upnl: null,
        funding: fromAtoms(p.accumulatedFundingQuoteLots),
        stop: trig(p.conditionalStopLossTriggers) ?? trig(p.stopLossTriggers),
        target: trig(p.conditionalTakeProfitTriggers) ?? trig(p.takeProfitTriggers),
      } satisfies PhxPosition;
    });
  const orders: PhxOrder[] = (sub.orders ?? []).flatMap((ev: any) =>
    (ev.orders ?? [])
      .filter((o: any) => !o.reduceOnly && !o.isStopLoss)
      .map((o: any) => ({
        sym: ev.symbol,
        dir: o.side === "bid" ? "up" : "down",
        price: Number(o.priceUsd),
        size: Number(o.sizeRemainingUnits ?? Number(o.sizeRemainingLots) / 10 ** lotDec(ev.symbol)),
        reduceOnly: !!o.reduceOnly,
        id: String(o.orderSequenceNumber),
      })),
  );
  return {
    registered: true,
    collateral: fromAtoms(sub.collateral),
    equity: money(m.portfolioValue) ?? fromAtoms(sub.collateral),
    withdrawable: money(m.withdrawableQuoteCollateral) ?? 0,
    positions,
    orders,
    riskState: m.riskState ?? null,
  };
}

/** USD per price tick on a market, from the SDK's own price packing (cached; tick sizes don't change). */
const usdPerTick = (c: PhoenixClient, sym: string) =>
  cachedFor(`tick:${sym}`, 3_600_000, async () => {
    const p = await c.orderPackets.buildLimitOrderPacket({ symbol: sym, side: Side.Bid, priceUsd: "1000.000000", baseUnits: "1" });
    return 1000 / Number(p.priceInTicks);
  });

/** A trader's conditional-orders account: where Phoenix keeps each position's exit and target triggers. */
async function conditionalOrdersAddress(c: PhoenixClient, authority: string) {
  const create = (await c.ixs.buildCreateConditionalOrdersAccount({ authority: address(authority) } as never)) as Instruction;
  return create.accounts?.[6]?.address ?? null;
}

/** Read a trader account straight from the chain, without Phoenix's API. For a local mainnet fork, where the API
 *  can't see fork-only state. Positions, entry, funding, collateral, exits and targets are exact. P&L and
 *  withdrawable are estimates from `marks` (initial margin at each market's max leverage), and so is the
 *  liquidation price (see `liqEstimate`). Resting orders are not read (they live in each market's book). */
export async function readAccountOnchain(
  rpcUrl: string,
  authority: string,
  marks: Pick<PhxMarket, "sym" | "mark" | "maxLev">[],
): Promise<PhxAccount> {
  const empty = { registered: false, collateral: 0, equity: 0, withdrawable: 0, positions: [], orders: [], riskState: null };
  const pda = await deriveTraderAddresses(address(authority) as never, 0, 0).traderAccount();
  const info = await createSolanaRpc(rpcUrl).getAccountInfo(pda, { encoding: "base64" }).send();
  if (!info.value) return empty;
  const t = decodeTrader(new Uint8Array(getBase64Encoder().encode(info.value.data[0])));
  const c = await ready(rpcUrl);
  const cfgs = await Promise.all(MARKETS.map((sym) => marketConfig(c, sym)));
  const bySymAsset = new Map(cfgs.map((m: any, i) => [String(m.assetId), { sym: MARKETS[i], dec: Number(m.baseLotsDecimals) }]));
  // Exit and target triggers per market: the upper ("greater") and lower ("less") trigger of the active order.
  const triggers = new Map<string, { upper: number | null; lower: number | null }>();
  const condAddr = await conditionalOrdersAddress(c, authority);
  const cond = condAddr ? (await createSolanaRpc(rpcUrl).getAccountInfo(condAddr, { encoding: "base64" }).send()).value : null;
  if (cond) {
    const coll = decodeConditionalOrderCollection(new Uint8Array(getBase64Encoder().encode(cond.data[0]))) as any;
    for (const o of coll.orders ?? []) {
      const mk = bySymAsset.get(String(o.assetId));
      if (!o.isActive || !mk) continue;
      const k = await usdPerTick(c, mk.sym);
      const at = (g: any) => (g?.isActive && Number(g.triggerPrice) > 0 ? Number(g.triggerPrice) * k : null);
      triggers.set(mk.sym, { upper: at(o.greaterTriggerOrder), lower: at(o.lessTriggerOrder) });
    }
  }
  let upnlSum = 0;
  let marginSum = 0;
  const positions: PhxPosition[] = [];
  for (const e of t.positions.entries as { key: bigint | number; value: any }[]) {
    const mk = bySymAsset.get(String(e.key));
    const lots = Number(e.value.baseLotPosition);
    if (!mk || lots === 0) continue;
    const size = Math.abs(lots) / 10 ** mk.dec;
    // Quote lots are micro-USD; the virtual quote position is minus the cost of a long (plus the proceeds of a short).
    const entry = Math.abs(Number(e.value.virtualQuoteLotPosition)) / 1e6 / size;
    const m = marks.find((x) => x.sym === mk.sym);
    const upnl = m ? (m.mark - entry) * size * Math.sign(lots) : null;
    upnlSum += upnl ?? 0;
    marginSum += m ? (size * m.mark) / m.maxLev : 0;
    const trig = triggers.get(mk.sym);
    const long = lots > 0;
    positions.push({
      sym: mk.sym,
      dir: long ? "up" : "down",
      size,
      entry,
      sizeUsd: size * entry,
      liq: null, // set below, once collateral and the other positions are known
      upnl,
      funding: Number(e.value.accumulatedFundingForActivePosition) / 1e6,
      // Long: the target is above (upper), the exit below. Short: the other way round.
      stop: (long ? trig?.lower : trig?.upper) ?? null,
      target: (long ? trig?.upper : trig?.lower) ?? null,
    });
  }
  const collateral = Number(t.state.quoteLotCollateral) / 1e6;
  for (const p of positions) {
    const m = marks.find((x) => x.sym === p.sym);
    const others = positions.filter((x) => x !== p).reduce((a, x) => a + (x.upnl ?? 0), 0);
    p.liq = m ? liqEstimate(p, collateral + others, m.maxLev) : null;
  }
  const equity = collateral + upnlSum;
  return { registered: true, collateral, equity, withdrawable: Math.max(0, equity - marginSum), positions, orders: [], riskState: null };
}

/** Liquidation price of one cross-margin position, holding everything else still: where equity falls to the
 *  maintenance margin (half the initial margin at the market's max leverage, as on Phoenix). `backing` is the
 *  collateral plus the other positions' P&L. Solves backing + q·(P − entry) = |q|·P·mmr for P (q signed size). */
export function liqEstimate(p: { dir: Dir; size: number; entry: number }, backing: number, maxLev: number) {
  const mmr = 0.5 / maxLev;
  const q = p.dir === "up" ? p.size : -p.size;
  const P = (q * p.entry - backing) / (q - p.size * mmr);
  return P > 0 && Number.isFinite(P) ? P : null;
}

let lots: Record<string, number> | null = null;
async function lotDecimals(c: PhoenixClient) {
  lots ??= Object.fromEntries(
    ((await cachedFor("markets", 600_000, () => c.api.markets().getMarkets())) as any[]).map((m) => [
      m.symbol,
      Number(m.baseLotsDecimals),
    ]),
  );
  return lots;
}

export interface PhxMarket {
  sym: string;
  mark: number;
  /** Funding per hour as a fraction (positive: longs pay). */
  fundingHourly: number;
  maxLev: number;
  takerFee: number;
  makerFee: number;
  lotDecimals: number;
}
/* Phoenix's API rate-limits (429), so market configs are cached for 10 minutes and prices for a few seconds,
   per isolate. A failed fetch is not cached. */
// Only finished values are cached (a pending promise can't be shared between Worker requests; see above).
const memo = new Map<string, { at: number; v: unknown }>();
async function cachedFor<T>(key: string, ms: number, f: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.v as T;
  const v = await f();
  memo.set(key, { at: Date.now(), v });
  return v;
}
const marketConfig = (c: PhoenixClient, sym: string) =>
  cachedFor(`m:${sym}`, 600_000, () => c.api.markets().getMarket(sym)) as Promise<any>;
const marketStats = (c: PhoenixClient) =>
  cachedFor("stats", 3_000, () => c.api.markets().getLatestMarketsStats()) as Promise<any>;

export async function readMarkets(rpcUrl: string): Promise<PhxMarket[]> {
  const c = phoenixClient(rpcUrl);
  const all = await marketStats(c);
  const rows: any[] = all?.markets ?? [];
  return Promise.all(
    MARKETS.map(async (sym) => {
      const m = await marketConfig(c, sym);
      const s = rows.find((x) => x?.symbol === sym) ?? (await c.api.markets().getLatestMarketStats(sym));
      return {
        sym,
        mark: Number(s.mark_price),
        // The API reports percent per hour.
        fundingHourly: Number(s.current_funding_rate) / 100,
        maxLev: Number(m.leverageTiers?.[0]?.maxLeverage ?? 25),
        takerFee: Number(m.takerFee),
        makerFee: Number(m.makerFee),
        lotDecimals: Number(m.baseLotsDecimals),
      };
    }),
  );
}

/* ---------- sign-up ---------- */

/** Phoenix's register-trader instructions. The payer (the user's wallet) pays fees and the account rent; Phoenix's
 *  onboarder co-signs when the signed transaction is sent through `sendRegister`. */
export async function buildRegister(rpcUrl: string, authority: string) {
  const c = phoenixClient(rpcUrl);
  const r = await c.api.exchange().buildRegisterIxs({ traderAuthority: authority, txFeePayer: authority, maxPositions: 32 });
  return { instructions: r.instructions.map(fromApiIx), onboarder: address(r.traderOnboarder), needed: r.includeRegisterTrader };
}
export async function sendRegister(rpcUrl: string, authority: string, transaction: string) {
  const c = phoenixClient(rpcUrl);
  return c.api.exchange().sendRegisterIxs({ transaction, traderAuthority: authority, txFeePayer: authority, maxPositions: 32 });
}
function fromApiIx(ix: {
  programId: string;
  data: number[];
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
}): Instruction {
  return {
    programAddress: address(ix.programId),
    data: Uint8Array.from(ix.data),
    accounts: ix.keys.map((k) => ({
      address: address(k.pubkey),
      role: k.isSigner
        ? k.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : k.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
  };
}

/* ---------- trading ---------- */

export interface OpenParams {
  authority: string;
  sym: MarketSym;
  dir: Dir;
  sizeUsd: number;
  /** USDC to move from the wallet into the Phoenix account first (0 when the account already holds enough). */
  depositUsd: number;
  /** Current price (market entry) or the dip price (resting limit). */
  price: number;
  /** "now": fill immediately up to `slippage` from the price. "dip": rest on the book at `price`. */
  entryMode: "now" | "dip";
  slippage?: number;
  stop: number;
  target: number;
}

/** Instructions for an open with its exit and target attached, plus the compute it needs. Phoenix places the
 *  exit and target itself once the entry fills (they are reduce-only and evaluated on the mark price). */
export async function buildOpen(rpcUrl: string, p: OpenParams) {
  const c = await ready(rpcUrl);
  const authority = address(p.authority);
  const market = await marketConfig(c, p.sym);
  const units = baseUnits(p.sizeUsd, p.price, Number(market.baseLotsDecimals));
  if (!(Number(units) > 0)) throw new Error("the size is smaller than one lot on Phoenix");
  const long = p.dir === "up";
  const side = long ? Side.Bid : Side.Ask;
  const close = long ? Side.Ask : Side.Bid;
  const ixs: Instruction[] = [];
  if (p.depositUsd > 0) {
    const dep = await c.ixs.buildDepositIxs({ authority, amount: toUsdcAtoms(p.depositUsd), feePayer: authority } as never);
    ixs.push(...(dep.instructions as Instruction[]));
  }
  const create = (await c.ixs.buildCreateConditionalOrdersAccount({ authority } as never)) as Instruction;
  const condAccount = create.accounts?.[6]?.address;
  const exists = condAccount ? await accountExists(rpcUrl, condAccount) : false;
  if (!exists) ixs.push(create);
  const limit = p.entryMode === "dip" ? p.price : p.price * (1 + (long ? 1 : -1) * (p.slippage ?? 0.01));
  const lot = (1 / 10 ** Number(market.baseLotsDecimals)).toFixed(Number(market.baseLotsDecimals));
  const ticks = async (usd: number) =>
    (await c.orderPackets.buildLimitOrderPacket({ symbol: p.sym, side: close, priceUsd: usd.toFixed(6), baseUnits: units }))
      .priceInTicks;
  const [stopTicks, targetTicks] = await Promise.all([ticks(p.stop), ticks(p.target)]);
  // Long: target above (greater), exit below (less). Short: the other way round.
  const upper = { triggerDirection: Direction.GreaterThan, tradeSide: close, triggerPrice: long ? targetTicks : stopTicks };
  const lower = { triggerDirection: Direction.LessThan, tradeSide: close, triggerPrice: long ? stopTicks : targetTicks };
  if (p.entryMode === "dip") {
    // Rests on the book at the dip; the exit and target attach to it and arm when it fills.
    // No expiry: Phoenix refuses a time limit on a limit order with exits attached ("Attached LO cannot have TIF"),
    // so it rests until it fills or the user cancels it.
    const packet = await c.orderPackets.buildLimitOrderPacket({
      symbol: p.sym,
      side,
      priceUsd: limit.toFixed(6),
      baseUnits: units,
    });
    ixs.push(
      (await c.ixs.buildPlaceLimitOrderWithConditionals({
        authority,
        symbol: p.sym,
        orderPacket: { __kind: "Limit", ...packet },
        greaterTriggerOrder: upper,
        lessTriggerOrder: lower,
      } as never)) as Instruction,
    );
  } else {
    // Enter now: immediate-or-cancel up to the slippage limit (any unfilled part is dropped), then the exit and
    // target on the whole position in the same transaction.
    const packet = await c.orderPackets.buildMarketOrderPacket({
      symbol: p.sym,
      side,
      baseUnits: units,
      priceLimitUsd: limit.toFixed(6),
      minBaseUnitsToFill: lot,
    });
    ixs.push(
      (await c.ixs.buildPlaceMarketOrder({ authority, symbol: p.sym, orderPacket: packet } as never)) as Instruction,
      (await c.ixs.buildPlacePositionConditionalOrder({
        authority,
        symbol: p.sym,
        greaterTriggerOrder: upper,
        lessTriggerOrder: lower,
        sizePercent: 100,
      } as never)) as Instruction,
    );
  }
  return { instructions: ixs, units: Number(units), cu: p.depositUsd > 0 ? 1_000_000 : 900_000 };
}

/** Close a position now: a reduce-only immediate order for its whole size, at most `slippage` from the price. */
export async function buildClose(
  rpcUrl: string,
  p: { authority: string; sym: string; dir: Dir; size: number; price: number; slippage: number },
) {
  const c = await ready(rpcUrl);
  const long = p.dir === "up";
  const side = long ? Side.Ask : Side.Bid;
  const market = await marketConfig(c, p.sym);
  const units = p.size.toFixed(Number(market.baseLotsDecimals));
  const packet = await c.orderPackets.buildMarketOrderPacket({
    symbol: p.sym,
    side,
    baseUnits: units,
    priceLimitUsd: (p.price * (1 + (long ? -1 : 1) * p.slippage)).toFixed(6),
    minBaseUnitsToFill: units,
    orderFlags: OrderFlags.ReduceOnly,
  });
  const ix = (await c.ixs.buildPlaceMarketOrder({
    authority: address(p.authority),
    symbol: p.sym,
    orderPacket: packet,
  } as never)) as Instruction;
  return { instructions: [ix], cu: 900_000 };
}

/** Cancel every resting order on one market (a waiting dip entry and anything attached to it). */
export async function buildCancel(rpcUrl: string, p: { authority: string; sym: string }) {
  const c = await ready(rpcUrl);
  const ix = (await c.ixs.buildCancelAll({ authority: address(p.authority), symbol: p.sym } as never)) as Instruction;
  return { instructions: [ix], cu: 400_000 };
}

/** Move USDC from the Phoenix account back to the wallet. */
export async function buildWithdraw(rpcUrl: string, p: { authority: string; usd: number }) {
  const c = await ready(rpcUrl);
  const authority = address(p.authority);
  const r = await c.ixs.buildWithdrawIxs({ authority, amount: toUsdcAtoms(p.usd), feePayer: authority } as never);
  return { instructions: r.instructions as Instruction[], cu: 600_000 };
}

async function accountExists(rpcUrl: string, a: Address) {
  const r = await createSolanaRpc(rpcUrl)
    .getAccountInfo(a, { encoding: "base64", dataSlice: { offset: 0, length: 0 } })
    .send();
  return !!r.value;
}
