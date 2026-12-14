/* Live trading on Jupiter Perps: the API builds each transaction, the embedded wallet signs it, the API relays it.
   Order progress comes from the server (OrderWatch Durable Object). */
import type { Pt, VenueId } from "@easyperp/core";
import { getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { create } from "zustand";
import { useAuth } from "../auth/store";
import { type Order, toast, tradeClosed, useApp } from "../store";
import { ApiError, api } from "./api";
import { signWithExternal } from "./extWallet";

const b64ToBytes = (s: string) => new Uint8Array(getBase64Encoder().encode(s));
const bytesToB64 = (b: Uint8Array) => getBase64Decoder().decode(b);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sign(b64: string) {
  const a = useAuth.getState().api;
  if (!a) throw new Error("Sign in first");
  const tx = b64ToBytes(b64);
  return bytesToB64(useAuth.getState().walletKind === "external" ? await signWithExternal(tx) : await a.signTransaction(tx));
}

/* ---------- funding vault ---------- */
export type VaultInfo =
  | { enabled: false }
  | { enabled: true; paused: boolean; feeBps: number; capBps: number | null; windowHours: number };
/** Vault facts (fee, cap, window), loaded once per session. `enabled: false` when the vault is off. */
export const useVault = create<{ info: VaultInfo | null }>(() => ({ info: null }));
let vaultLoad: Promise<void> | null = null;
export function loadVault() {
  vaultLoad ??= api<VaultInfo>("/vault")
    .then((info) => useVault.setState({ info }))
    .catch(() => useVault.setState({ info: { enabled: false } }));
  return vaultLoad;
}
/** The app fee and daily cover limit for a trade of `sizeUsd`, or null when the vault isn't charging. */
export function vaultTerms(info: VaultInfo | null, sizeUsd: number) {
  if (!info?.enabled || info.paused) return null;
  return {
    fee: Math.max(0.000001, Math.ceil((sizeUsd * 1e6 * info.feeBps) / 10_000) / 1e6),
    feeBps: info.feeBps,
    capYearly: info.capBps != null ? info.capBps / 10_000 : null,
    capDay: info.capBps != null ? (sizeUsd * info.capBps) / 10_000 / 365 : null,
    hours: info.windowHours,
  };
}

export type CoverageView =
  | { state: "active"; endsAt: number }
  | { state: "settling" }
  | { state: "paid"; paid: number | null }
  | { state: "none"; reason: string };

export async function livePrices() {
  return (await api<{ prices: Record<string, number> }>("/prices")).prices;
}

/** Scale the drawn plan (made on the chart's price `chartNow`) to the live price, keeping its percentages. */
export function scaleToLive(o: Order, live: number, chartNow: number) {
  const k = live / chartNow;
  return { price: live, k, entry: o.c.entry * k, stop: o.c.stop * k, target: o.c.target * k, liq: o.c.liq * k };
}

/* The drawn line of a live trade, kept in this browser (the server only stores the levels). Saved as a share of
   the price it was drawn at, so it is placed on the real entry price when shown. Key: the position id. */
const pathKey = (positionId: string) => `ep.lpath.${positionId}`;
export function saveLivePath(positionId: string, o: Order) {
  if (!o.path.length) return;
  try {
    localStorage.setItem(pathKey(positionId), JSON.stringify(o.path.map((q) => ({ t: q.t, r: q.p / o.c.entry }))));
  } catch {}
}
/** The saved drawn line for a live position, placed on its entry price; null if it was not drawn in this browser. */
export function livePath(positionId: string, entry: number): Pt[] | null {
  try {
    const raw = localStorage.getItem(pathKey(positionId));
    if (!raw) return null;
    return (JSON.parse(raw) as { t: number; r: number }[]).map((q) => ({ t: q.t, p: q.r * entry }));
  } catch {
    return null;
  }
}

const patch = (key: string, p: Partial<Order>) => {
  const cur = useApp.getState().order;
  if (cur?.key === key) useApp.setState({ order: { ...cur, ...p } });
};

/** Runs a live open end to end: prepare → sign → relay → wait for the keeper → set exit and target. */
export async function runLive(o: Order) {
  if (o.c.entryMode === "dip") return runLiveDip(o);
  const key = o.key;
  const lv = o.liveLevels!;
  let step = 0;
  try {
    patch(key, { status: "running", step: 0, note: "Approve in your wallet" });
    const prep = await api<{ order: { id: string; state: string }; transaction: string | null }>("/orders", {
      method: "POST",
      json: {
        idemKey: key,
        sym: o.sym,
        dir: o.c.dir,
        collUsd: +o.c.coll.toFixed(2),
        sizeUsd: +o.c.E.toFixed(2),
        stop: lv.stop,
        target: lv.target,
        // Extra targets (before the final one), at the live price; each closes an equal share on Jupiter.
        targets: o.c.targets.slice(0, -1).map((t) => t.p * lv.k),
        timedExitH: useApp.getState().timed ? o.c.tEnd : null,
        entryMode: o.c.entryMode,
      },
    });
    const id = prep.order.id;
    patch(key, { orderId: id });
    saveLivePath(`pos_${id}`, o);
    if (prep.transaction) {
      const signed = await sign(prep.transaction);
      step = 1;
      patch(key, { step: 1, note: "Sending to Solana" });
      await api(`/orders/${id}/submit`, { method: "POST", json: { transaction: signed } });
    }
    // Follow the server-side watcher. A busy market can make filling slow: the money is safe either way (it opens or
    // comes back), so after a while the window says so and can be closed; Positions keeps following it.
    const t0 = Date.now();
    let positionId: string | null = null;
    while (Date.now() - t0 < 30 * 60_000) {
      await sleep(Date.now() - t0 < 180_000 ? 1500 : 5000);
      const r = await api<{ order: { state: string; error?: string; slow?: boolean }; positionId: string | null }>(
        `/orders/${id}`,
      ).catch((e) => {
        if (e instanceof ApiError && e.status === 0) return null; // connection blip: keep following
        throw e;
      });
      if (!r) continue;
      if (r.order.state === "failed") throw Object.assign(new Error(r.order.error ?? "Order failed"), { step });
      if (r.order.state === "submitted") step = 1;
      if (r.order.state === "waiting") {
        step = 2;
        patch(
          key,
          r.order.slow ? { step: 2, slow: true, note: "Taking longer than usual" } : { step: 2, note: "Opening your position" },
        );
      }
      if (r.order.state === "filled") {
        positionId = r.positionId;
        break;
      }
    }
    if (!positionId) {
      patch(key, { slow: true, note: "Still opening. Follow it in Positions." });
      return;
    }
    const stillShown = useApp.getState().order?.key === key;
    patch(key, { status: "done", step: 4, note: undefined, slow: false, protect: "pending", positionId });
    if (useApp.getState().remind) remindOn(positionId);
    useApp.setState({ path: [], undo: [], entryMode: "now", exitMode: "tight", sheetOpen: false });
    // Setting the exit and target needs a wallet approval: only ask while the person is looking at this order.
    // Otherwise the position card in Positions asks for it.
    if (!stillShown) {
      toast("Your trade is open. Set its exit and target in Positions.", 5000);
      return;
    }
    const ok = await protect(positionId);
    patch(key, { protect: ok ? "ok" : "failed" });
  } catch (e) {
    const err = e as Error & { step?: number };
    patch(key, { status: "failed", failAt: err.step ?? step, error: err.message, note: undefined });
  }
}

/** The wallet's one-time setup for dip entries (two nonce accounts, about 0.003 SOL of rent it keeps). */
async function ensureNonces(key: string) {
  const r = await api<{ ready: boolean; transaction: string | null }>("/nonces", { method: "POST" });
  if (r.ready || !r.transaction) return;
  patch(key, { note: "One-time setup for dip orders: approve in your wallet" });
  await api("/nonces/submit", { method: "POST", json: { transaction: await sign(r.transaction) } });
  patch(key, { note: "Finishing the setup" });
  const t0 = Date.now();
  while (Date.now() - t0 < 60_000) {
    await sleep(2000);
    if ((await api<{ ready: boolean }>("/nonces")).ready) return;
  }
  throw new Error("The one-time setup is taking long. Try again in a minute.");
}

/** A live dip entry: the wallet signs the entry and its exit and target now; our server sends the entry when the
 *  price reaches the dip (until the drawn line ends), and the exit and target right after it fills. */
async function runLiveDip(o: Order) {
  const key = o.key;
  const lv = o.liveLevels!;
  let step = 0;
  try {
    patch(key, { status: "running", step: 0, note: "Checking your wallet" });
    await ensureNonces(key);
    patch(key, { note: "Approve the entry, then its exit and target" });
    const prep = await api<{
      order: { id: string; state: string; trigger: number | null; expiresAt: number | null };
      transaction: string | null;
      protectTransaction: string | null;
    }>("/orders", {
      method: "POST",
      json: {
        idemKey: key,
        sym: o.sym,
        dir: o.c.dir,
        collUsd: +o.c.coll.toFixed(2),
        sizeUsd: +o.c.E.toFixed(2),
        entryMode: "dip",
        entry: lv.entry,
        // Wait until the drawn line ends (at least 5 minutes).
        waitSec: Math.max(300, Math.round(o.c.tEnd * 3600)),
        stop: lv.stop,
        target: lv.target,
        targets: o.c.targets.slice(0, -1).map((t) => t.p * lv.k),
        timedExitH: useApp.getState().timed ? o.c.tEnd : null,
      },
    });
    const id = prep.order.id;
    patch(key, { orderId: id });
    saveLivePath(`pos_${id}`, o);
    let order = prep.order;
    if (prep.transaction && prep.protectTransaction) {
      const entry = await sign(prep.transaction);
      patch(key, { note: "Now approve the exit and target" });
      const prot = await sign(prep.protectTransaction);
      step = 1;
      patch(key, { step: 1, note: "Handing it to our watcher" });
      order = (
        await api<{ order: typeof prep.order }>(`/orders/${id}/arm`, {
          method: "POST",
          json: { transaction: entry, protectTransaction: prot },
        })
      ).order;
    }
    if (order.state !== "armed") throw Object.assign(new Error(`This order is ${order.state} already.`), { step });
    patch(key, {
      status: "done",
      step: 4,
      note: undefined,
      armed: { trigger: order.trigger ?? lv.entry, expiresAt: order.expiresAt ?? 0 },
    });
    if (useApp.getState().remind) remindOn(`pos_${id}`);
    useApp.setState({ path: [], undo: [], entryMode: "now", exitMode: "tight", sheetOpen: false });
  } catch (e) {
    const err = e as Error & { step?: number };
    patch(key, { status: "failed", failAt: err.step ?? step, error: err.message, note: undefined });
  }
}

/** Cancel a waiting dip entry; the signed transactions are dropped on the server. */
export async function cancelDip(orderId: string) {
  try {
    await api(`/orders/${orderId}/cancel`, { method: "POST" });
    toast("Cancelled. Nothing was opened.");
    return true;
  } catch (e) {
    toast(`Couldn't cancel: ${(e as Error).message}`, 5000);
    return false;
  }
}

/** Puts the planned exit and target on chain as Jupiter trigger orders (needs one wallet approval). */
export async function protect(positionId: string) {
  try {
    const { transaction } = await api<{ transaction: string }>(`/positions/${positionId}/protect`, { method: "POST" });
    await api(`/positions/${positionId}/submit`, { method: "POST", json: { transaction: await sign(transaction) } });
    return true;
  } catch (e) {
    toast(`Your exit and target aren't set yet: ${(e as Error).message} You can set them from Positions.`, 6000);
    return false;
  }
}

export async function closeLive(positionId: string) {
  try {
    const { transaction, slippage } = await api<{ transaction: string; slippage: number; limitPrice: number }>(
      `/positions/${positionId}/close`,
      { method: "POST" },
    );
    await api(`/positions/${positionId}/submit`, { method: "POST", json: { transaction: await sign(transaction) } });
    toast(
      `Closing your position. This usually takes a few seconds${slippage > 0.02 ? ", and allows a bigger price move this time" : ""}.`,
    );
    return true;
  } catch (e) {
    toast(`Your position is still open: ${(e as Error).message}`, 6000);
    return false;
  }
}

export interface LivePosition {
  id: string;
  /** Where it is held (default Jupiter: the server's /positions only returns Jupiter positions). */
  venue?: VenueId;
  sym: string;
  dir: "up" | "down";
  entry: number;
  sizeUsd: number;
  /** Collateral the trade was sized for. Null for a Phoenix trade placed outside this browser (cross margin). */
  collUsd: number | null;
  stop: number;
  target: number;
  liq: number;
  state: "open" | "exit";
  needs: "protect" | "close" | null;
  protected: boolean;
  timedExitAt: number | null;
  openedAt: number;
  mark: number | null;
  /** Why the last close didn't fill (the price moved past its limit), if it didn't. */
  closeError: string | null;
  /** How far from the current price the next close accepts (0.02 = 2%). */
  nextExitSlippage: number;
  /** Funding vault coverage of the first 24h of borrow fees, or null if this trade had none. */
  coverage: CoverageView | null;
  /** Phoenix: funding settled so far (positive: received). */
  funding?: number;
}
export interface LiveReceipt {
  id: string;
  positionId: string;
  sym: string;
  dir: "up" | "down";
  entry: number;
  exit: number;
  sizeUsd: number;
  collUsd: number;
  reason: string;
  priceResult: number;
  fees: number;
  borrow: number;
  net: number;
  returned: number;
  txSig: string | null;
  openedAt: number;
  closedAt: number;
  /** Borrow fees the funding vault paid back (USDC, sent separately from Jupiter's close). */
  borrowRefund: number | null;
}
/* Real price around a closed trade, for its share card. Candle size is the smallest one whose served history
   (1m: 2h, 5m: 6h, 15m: 24h, 1h: ~11 days, 1d: ~66 days) still reaches back to before the open. */
const CANDLE_COVER: [number, number][] = [
  [60, 2],
  [300, 6],
  [900, 24],
  [3600, 280],
  [86400, 1600],
];
/** The real price from open to close (hours from the open) and some history before it; null if it can't be loaded. */
export async function receiptPrices(r: LiveReceipt): Promise<{ actual: Pt[]; hist: Pt[] } | null> {
  const dur = Math.max(0.25, (r.closedAt - r.openedAt) / 3600);
  const from = r.openedAt - dur * 0.6 * 3600;
  const ageH = (Date.now() / 1000 - from) / 3600;
  const g =
    CANDLE_COVER.find(([gs, h]) => ageH <= h && dur * 3600 >= gs * 3)?.[0] ?? CANDLE_COVER.find(([, h]) => ageH <= h)?.[0];
  if (!g) return null;
  try {
    const res = await fetch(`/api/candles/${r.sym}?g=${g}`);
    if (!res.ok) return null;
    const { candles } = (await res.json()) as { candles: [number, number, ...number[]][] };
    const at = (t: number) => (t - r.openedAt) / 3600;
    // A candle's close is its price at its end (start + g).
    const pts = candles.map(([t, p]) => ({ t: at(t + g), p }));
    const hist = pts.filter((q) => q.t >= at(from) && q.t < 0);
    const actual = [{ t: 0, p: r.entry }, ...pts.filter((q) => q.t > 0 && q.t < dur), { t: dur, p: r.exit }];
    return { actual, hist: hist.length ? [...hist, { t: 0, p: r.entry }] : [] };
  } catch {
    return null;
  }
}

/** A live dip entry, signed and waiting for its price. */
export interface WaitingOrder {
  id: string;
  /** Where it waits (default Jupiter: our watcher holds it; Phoenix: it rests on Phoenix's book). */
  venue?: VenueId;
  sym: string;
  dir: "up" | "down";
  trigger: number;
  /** Unix seconds; 0 = no time limit (Phoenix dip orders rest until filled or cancelled). */
  expiresAt: number;
  collUsd: number | null;
  sizeUsd: number;
  stop: number | null;
  target: number | null;
  mark: number | null;
  error: string | null;
}
/** A live order that was sent and is still opening (usually seconds; longer when the market is busy). */
export interface OpeningOrder {
  id: string;
  sym: string;
  dir: "up" | "down";
  collUsd: number;
  sizeUsd: number;
  slow: boolean;
}
export const fetchLivePositions = () =>
  api<{ positions: LivePosition[]; receipts: LiveReceipt[]; waiting?: WaitingOrder[]; opening?: OpeningOrder[] }>("/positions");

/* ---------- closes of live trades: record of reads and the close reminder ---------- */
const loadIds = (k: string): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(k) ?? "null");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const saveIds = (k: string, ids: string[]) => {
  try {
    localStorage.setItem(k, JSON.stringify(ids.slice(-100)));
  } catch {}
};
/** Live positions opened with the reminder switch on (position ids). */
function remindOn(positionId: string) {
  saveIds("ep.lremind", [...loadIds("ep.lremind").filter((x) => x !== positionId), positionId]);
}

/** Checks the server's receipts for live trades that closed since the last look, wherever the user is in the app.
 *  The first check only remembers what's there, so old receipts don't arrive as a burst of reminders. */
export async function checkLiveCloses() {
  const d = await fetchLivePositions();
  useApp.setState({ liveOpen: d.positions.filter((p) => p.state === "open").length });
  const first = localStorage.getItem("ep.lseen") == null;
  const seen = new Set(loadIds("ep.lseen"));
  const fresh = d.receipts.filter((r) => !seen.has(r.id));
  if (!fresh.length && !first) return;
  saveIds("ep.lseen", [...seen, ...fresh.map((r) => r.id)]);
  if (first) return;
  const remind = new Set(loadIds("ep.lremind"));
  for (const r of [...fresh].reverse()) {
    tradeClosed({
      sym: r.sym,
      right: (r.dir === "up" ? 1 : -1) * (r.exit - r.entry) > 0,
      net: r.net,
      remind: remind.has(r.positionId),
      at: r.closedAt * 1000,
    });
  }
  saveIds(
    "ep.lremind",
    [...remind].filter((id) => !fresh.some((r) => r.positionId === id)),
  );
}
