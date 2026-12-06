/* Live trading on Jupiter Perps: the API builds each transaction, the embedded wallet signs it, the API relays it.
   Order progress comes from the server (OrderWatch Durable Object). */
import type { Pt } from "@easyperp/core";
import { getBase64Decoder, getBase64Encoder } from "@solana/kit";
import { create } from "zustand";
import { useAuth } from "../auth/store";
import { type Order, toast, tradeClosed, useApp } from "../store";
import { api } from "./api";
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

/** Scale the drawn plan (made on the chart's price) to the live price, keeping its percentages. */
export function scaleToLive(o: Order, live: number) {
  const k = live / o.c.entry;
  return { price: live, stop: o.c.stop * k, target: o.c.target * k, liq: o.c.liq * k };
}

/* The drawn line of a live trade, kept in this browser (the server only stores the levels). Saved as a share of
   the price it was drawn at, so it is placed on the real entry price when shown. Key: the position id. */
const pathKey = (positionId: string) => `ep.lpath.${positionId}`;
function saveLivePath(positionId: string, o: Order) {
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
        targets: o.c.targets.slice(0, -1).map((t) => (t.p * lv.price) / o.c.entry),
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
    // Follow the server-side watcher.
    const t0 = Date.now();
    let positionId: string | null = null;
    while (Date.now() - t0 < 180_000) {
      await sleep(1500);
      const r = await api<{ order: { state: string; error?: string }; positionId: string | null }>(`/orders/${id}`);
      if (r.order.state === "failed") throw Object.assign(new Error(r.order.error ?? "Order failed"), { step });
      if (r.order.state === "submitted") step = 1;
      if (r.order.state === "waiting") {
        step = 2;
        patch(key, { step: 2, note: "Jupiter's keeper is filling it" });
      }
      if (r.order.state === "filled") {
        positionId = r.positionId;
        break;
      }
    }
    if (!positionId) throw Object.assign(new Error("Still waiting for the fill. Check Positions in a moment."), { step: 2 });
    patch(key, { status: "done", step: 4, note: undefined, protect: "pending", positionId });
    if (useApp.getState().remind) remindOn(positionId);
    useApp.setState({ path: [], undo: [], entryMode: "now", exitMode: "tight", sheetOpen: false });
    const ok = await protect(positionId);
    patch(key, { protect: ok ? "ok" : "failed" });
  } catch (e) {
    const err = e as Error & { step?: number };
    patch(key, { status: "failed", failAt: err.step ?? step, error: err.message, note: undefined });
  }
}

/** Puts the planned exit and target on chain as Jupiter trigger orders (needs one wallet approval). */
export async function protect(positionId: string) {
  try {
    const { transaction } = await api<{ transaction: string }>(`/positions/${positionId}/protect`, { method: "POST" });
    await api(`/positions/${positionId}/submit`, { method: "POST", json: { transaction: await sign(transaction) } });
    return true;
  } catch (e) {
    toast(`Exit and target not set: ${(e as Error).message}`, 5000);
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
      `Close sent. Jupiter's keeper settles it in a few seconds, at up to ${Math.round(slippage * 100)}% from the current price.`,
    );
    return true;
  } catch (e) {
    toast(`Close failed: ${(e as Error).message}`, 5000);
    return false;
  }
}

export interface LivePosition {
  id: string;
  sym: string;
  dir: "up" | "down";
  entry: number;
  sizeUsd: number;
  collUsd: number;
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
  closedAt: number;
  /** Borrow fees the funding vault paid back (USDC, sent separately from Jupiter's close). */
  borrowRefund: number | null;
}
export const fetchLivePositions = () => api<{ positions: LivePosition[]; receipts: LiveReceipt[] }>("/positions");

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
