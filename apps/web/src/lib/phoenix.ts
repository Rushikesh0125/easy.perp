/* Live trading on Phoenix Perps. The API builds each transaction, the embedded wallet signs it, the API relays it
   (sign-up goes through Phoenix, whose onboarder co-signs). Phoenix holds the position, the waiting dip order and
   the attached exit and target itself, so progress is read back from the Phoenix account. */
import { PHOENIX } from "@easyperp/core";
import { type Order, toast, tradeClosed, useApp } from "../store";
import { api } from "./api";
import { type LivePosition, saveLivePath, sign, type WaitingOrder } from "./live";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PhxPosition {
  sym: string;
  dir: "up" | "down";
  size: number;
  entry: number;
  sizeUsd: number;
  liq: number | null;
  funding: number;
  stop: number | null;
  target: number | null;
}
export interface PhxOrder {
  sym: string;
  dir: "up" | "down";
  price: number;
  size: number;
  id: string;
}
export interface PhxMarket {
  sym: string;
  mark: number;
  fundingHourly: number;
  maxLev: number;
}
export interface PhxAccountView {
  wallet: string;
  account: {
    registered: boolean;
    collateral: number;
    equity: number;
    withdrawable: number;
    positions: PhxPosition[];
    orders: PhxOrder[];
    riskState: string | null;
  };
  markets: PhxMarket[];
  slippage: { open: number; close: number };
}

export const fetchPhoenix = () => api<PhxAccountView>("/phoenix/account");

/* ---------- per-trade details kept in this browser ---------- */
export interface PhxMeta {
  /** Unix seconds the trade was placed. */
  openedAt: number;
  /** Collateral the trade was sized for (Phoenix itself uses the whole account as cross margin). */
  collUsd: number;
  /** Planned exit and target (shown on a waiting dip; an open position reads them from Phoenix). */
  stop?: number;
  target?: number;
}
const metaKey = (sym: string) => `ep.phx.meta.${sym}`;
function saveMeta(sym: string, m: PhxMeta) {
  try {
    localStorage.setItem(metaKey(sym), JSON.stringify(m));
  } catch {}
}
/** What this browser saved when it placed the trade on `sym`; null if it was placed elsewhere. */
export function phxMeta(sym: string): PhxMeta | null {
  try {
    const raw = localStorage.getItem(metaKey(sym));
    return raw ? (JSON.parse(raw) as PhxMeta) : null;
  } catch {
    return null;
  }
}

/** Estimated result of a position at a price: move minus Phoenix's taker fees both ways, plus funding so far. */
export function phxNet(p: PhxPosition, mark: number) {
  const g = p.dir === "up" ? 1 : -1;
  return p.size * g * (mark - p.entry) - p.sizeUsd * (PHOENIX.feeOpen + PHOENIX.feeClose) + p.funding;
}

/** Sends a transaction we prepared (id) after the wallet signs it; waits until it lands. */
async function signAndSend(id: string, transaction: string, waitMs = 60_000) {
  const signed = await sign(transaction);
  const { signature } = await api<{ signature: string }>(`/phoenix/tx/${id}/submit`, {
    method: "POST",
    json: { transaction: signed },
  });
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await sleep(1500);
    const r = await api<{ landed: "pending" | "confirmed" | "failed" | null }>(`/phoenix/tx/${id}`);
    if (r.landed === "confirmed") return signature;
    if (r.landed === "failed") throw new Error("Solana rejected the transaction. Nothing changed.");
  }
  throw new Error("Still waiting for Solana to confirm. Check Positions in a moment.");
}

/** Phoenix sign-up, once per wallet. The wallet pays a little SOL of account rent. */
async function ensureAccount(note: (s: string) => void) {
  const r = await api<{ ready: boolean; id?: string; transaction: string | null }>("/phoenix/register", { method: "POST" });
  if (r.ready || !r.transaction || !r.id) return;
  note("One-time Phoenix sign-up: approve in your wallet");
  await signAndSend(r.id, r.transaction);
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000) {
    if ((await fetchPhoenix()).account.registered) return;
    await sleep(2000);
  }
  throw new Error("Phoenix sign-up is taking long. Try again in a minute.");
}

const patch = (key: string, p: Partial<Order>) => {
  const cur = useApp.getState().order;
  if (cur?.key === key) useApp.setState({ order: { ...cur, ...p } });
};

/** Runs a live Phoenix open end to end: sign-up if needed → prepare → sign → send → read the position back.
 *  Enter now fills at once with exit and target on the position; a dip entry rests on Phoenix's book with them
 *  attached, and Phoenix fills it if the price gets there before the drawn line ends. */
export async function runPhoenix(o: Order) {
  const key = o.key;
  const lv = o.liveLevels!;
  const dip = o.c.entryMode === "dip";
  let step = 0;
  try {
    patch(key, { status: "running", step: 0, note: "Checking your Phoenix account" });
    await ensureAccount((note) => patch(key, { note }));
    patch(key, { note: "Approve in your wallet" });
    const prep = await api<{ id: string; transaction: string; depositUsd: number }>("/phoenix/orders", {
      method: "POST",
      json: {
        idemKey: key,
        sym: o.sym,
        dir: o.c.dir,
        collUsd: +o.c.coll.toFixed(2),
        sizeUsd: +o.c.E.toFixed(2),
        stop: lv.stop,
        // Phoenix takes one target per trade: the end of the drawn line.
        target: lv.target,
        entryMode: o.c.entryMode,
        ...(dip ? { entry: lv.entry, waitSec: Math.max(300, Math.round(o.c.tEnd * 3600)) } : {}),
      },
    });
    patch(key, {
      orderId: prep.id,
      note: prep.depositUsd > 0 ? `Moves ${prep.depositUsd.toFixed(2)} USDC into Phoenix` : undefined,
    });
    step = 1;
    patch(key, { step: 1, note: "Sending to Solana" });
    await signAndSend(prep.id, prep.transaction);
    step = 2;
    patch(key, { step: 2, note: dip ? "Placing it on Phoenix's book" : "Phoenix is filling it" });
    // Read it back from Phoenix.
    const t0 = Date.now();
    let found = false;
    while (Date.now() - t0 < 30_000 && !found) {
      const a = (await fetchPhoenix()).account;
      found = dip ? a.orders.some((q) => q.sym === o.sym) : a.positions.some((q) => q.sym === o.sym);
      if (!found) await sleep(2000);
    }
    if (!found)
      throw Object.assign(
        new Error(
          dip
            ? "The order didn't show on Phoenix's book; it may have expired. Check Positions."
            : "Nothing filled within the price limit. No money moved except any deposit, which stays in your Phoenix balance.",
        ),
        { step: 2 },
      );
    const positionId = `phx:${o.sym}`;
    // Phoenix doesn't keep these per trade (cross margin, one net position per market), so this browser does, for the
    // card's chart, leverage and "Committed": the drawn line, when it opened and the collateral the trade was sized for.
    saveLivePath(positionId, o);
    saveMeta(o.sym, { openedAt: Math.floor(Date.now() / 1000), collUsd: +o.c.coll.toFixed(2), stop: lv.stop, target: lv.target });
    patch(key, {
      status: "done",
      step: 4,
      note: undefined,
      positionId,
      protect: "ok",
      // Phoenix dip orders have no time limit (expiresAt 0): they rest until filled or cancelled.
      ...(dip ? { armed: { trigger: lv.entry, expiresAt: 0 } } : {}),
    });
    if (useApp.getState().remind) remindOn(positionId);
    useApp.setState({ path: [], undo: [], entryMode: "now", exitMode: "tight", sheetOpen: false });
    void refreshPhoenix();
  } catch (e) {
    const err = e as Error & { step?: number };
    patch(key, { status: "failed", failAt: err.step ?? step, error: err.message, note: undefined });
  }
}

async function run(kind: string, path: string, done: string, json?: unknown) {
  try {
    const r = await api<{ id: string; transaction: string }>(path, { method: "POST", json: json ?? {} });
    await signAndSend(r.id, r.transaction);
    toast(done);
    void refreshPhoenix();
    return true;
  } catch (e) {
    toast(`${kind} failed: ${(e as Error).message}`, 5000);
    return false;
  }
}
export const closePhoenix = (sym: string) =>
  run("Close", `/phoenix/positions/${sym}/close`, "Closed on Phoenix. The result is in your Phoenix balance.");
export const cancelPhoenix = (sym: string) => run("Cancel", `/phoenix/orders/${sym}/cancel`, "Cancelled. Nothing was opened.");
export const withdrawPhoenix = (usd?: number) =>
  run("Withdraw", "/phoenix/withdraw", "Moved to your wallet.", usd != null ? { usd } : {});

/* ---------- balance and closes, checked in the background ---------- */
const REMIND = "ep.phx.remind";
const LAST = "ep.phx.last";
function remindOn(id: string) {
  try {
    const ids = JSON.parse(localStorage.getItem(REMIND) ?? "[]") as string[];
    localStorage.setItem(REMIND, JSON.stringify([...ids.filter((x) => x !== id), id].slice(-50)));
  } catch {}
}
/** Refreshes the Phoenix balance and open count; a position that was open last time and is gone now closed
 *  (at its exit, its target, by hand, or forced), so it joins the record of reads with an estimated result. */
export async function refreshPhoenix() {
  const v = await fetchPhoenix();
  useApp.setState({ phxFree: v.account.withdrawable, liveOpen: v.account.positions.length });
  const marks = Object.fromEntries(v.markets.map((m) => [m.sym, m.mark]));
  let last: (PhxPosition & { mark: number })[] = [];
  try {
    last = JSON.parse(localStorage.getItem(LAST) ?? "[]");
  } catch {}
  const now = v.account.positions.map((p) => ({ ...p, mark: marks[p.sym] ?? p.entry }));
  localStorage.setItem(LAST, JSON.stringify(now));
  let remind: string[] = [];
  try {
    remind = JSON.parse(localStorage.getItem(REMIND) ?? "[]");
  } catch {}
  for (const p of last.filter((q) => !now.some((n) => n.sym === q.sym && n.dir === q.dir))) {
    const net = phxNet(p, p.mark);
    const id = `phx:${p.sym}`;
    tradeClosed({
      sym: p.sym,
      right: (p.dir === "up" ? 1 : -1) * (p.mark - p.entry) > 0,
      net,
      remind: remind.includes(id),
      at: Date.now(),
    });
    localStorage.setItem(REMIND, JSON.stringify(remind.filter((x) => x !== id)));
  }
  return v;
}

/* ---------- the account in the Positions screen's terms ---------- */

/** Phoenix positions and resting dip orders as the Positions screen shows every live trade. Ids start "phx:". */
export function phoenixAsLive(v: PhxAccountView): { positions: LivePosition[]; waiting: WaitingOrder[] } {
  const mark = (sym: string) => v.markets.find((m) => m.sym === sym)?.mark ?? null;
  const now = Math.floor(Date.now() / 1000);
  const positions = v.account.positions.map((p): LivePosition => {
    const meta = phxMeta(p.sym);
    // A level Phoenix doesn't report sits on the nearest known one; `protected` says whether exit and target exist.
    const stop = p.stop ?? p.entry;
    return {
      id: `phx:${p.sym}`,
      venue: "phoenix",
      sym: p.sym,
      dir: p.dir,
      entry: p.entry,
      sizeUsd: p.sizeUsd,
      collUsd: meta?.collUsd ?? null,
      stop,
      target: p.target ?? p.entry,
      liq: p.liq ?? stop,
      state: "open",
      needs: null,
      protected: p.stop != null && p.target != null,
      timedExitAt: null,
      openedAt: meta?.openedAt ?? now,
      mark: mark(p.sym),
      closeError: null,
      nextExitSlippage: v.slippage?.close ?? 0.02,
      coverage: null,
      funding: p.funding,
    };
  });
  const waiting = v.account.orders.map((o): WaitingOrder => {
    const meta = phxMeta(o.sym);
    return {
      id: `phx:${o.sym}:${o.id}`,
      venue: "phoenix",
      sym: o.sym,
      dir: o.dir,
      trigger: o.price,
      expiresAt: 0,
      collUsd: meta?.collUsd ?? null,
      sizeUsd: o.size * o.price,
      stop: meta?.stop ?? null,
      target: meta?.target ?? null,
      mark: mark(o.sym),
      error: null,
    };
  });
  return { positions, waiting };
}
