/* Earn: stake USDC in the funding vault. Live mode reads the vault through the API and signs stake transactions with
   the user's own wallet; demo mode runs a simulated vault on the demo trading balance. Both expose the same shape. */
import { create } from "zustand";
import { toast, useApp } from "../store";
import { api } from "./api";
import { sign } from "./live";

export interface VaultStats {
  enabled: boolean;
  paused?: boolean;
  breaker?: boolean;
  totalAssets?: number;
  reserved?: number;
  maxTotalAssets?: number;
  paidToday?: number;
  dailyPayoutCap?: number;
  apr?: number | null;
  aprDays?: number | null;
  feeBps?: number;
  stakerSharePct?: number;
  cooldownDays?: number;
}
export interface MyStake {
  walletUsdc: number;
  value: number;
  shareOfVault: number;
  withdrawal: { valueAtRequest: number; valueNow: number; unlockTs: number } | null;
}
export type EarnAction = "deposit" | "request" | "cancel" | "complete";

const DAY = 86_400;
const YEAR = 365 * DAY;
export const COOLDOWN_DAYS = 7;

/* ---------------- demo: a simulated vault ---------------- */
interface Demo {
  /** The user's stake value at `since`, growing at the vault's yield. */
  base: number;
  since: number;
  withdrawal: { valueAtRequest: number; unlockTs: number } | null;
}
/** The simulated vault: about the median of the stress test's "Balanced" design (11%/yr to stakers). */
export const DEMO_VAULT = {
  apr: 0.112,
  others: 1_240_000,
  reserved: 3_420,
  paidToday: 182.4,
  cap: 2_000_000,
  feeBps: 2,
  sharePct: 70,
};
export const useDemoEarn = create<Demo>(() => ({ base: 0, since: Date.now() / 1000, withdrawal: null }));
const grow = (d: Demo, nowSec: number) => d.base * (1 + DEMO_VAULT.apr) ** ((nowSec - d.since) / YEAR);

export function demoStats(nowSec: number): VaultStats {
  const mine = grow(useDemoEarn.getState(), nowSec);
  const total = DEMO_VAULT.others + mine;
  return {
    enabled: true,
    paused: false,
    breaker: false,
    totalAssets: total,
    reserved: DEMO_VAULT.reserved,
    maxTotalAssets: DEMO_VAULT.cap,
    paidToday: DEMO_VAULT.paidToday,
    dailyPayoutCap: total * 0.05,
    apr: DEMO_VAULT.apr,
    aprDays: 7,
    feeBps: DEMO_VAULT.feeBps,
    stakerSharePct: DEMO_VAULT.sharePct,
    cooldownDays: COOLDOWN_DAYS,
  };
}
export function demoMine(nowSec: number): MyStake {
  const d = useDemoEarn.getState();
  const value = grow(d, nowSec);
  return {
    walletUsdc: useApp.getState().trading,
    value,
    shareOfVault: value / (DEMO_VAULT.others + value),
    withdrawal: d.withdrawal ? { ...d.withdrawal, valueNow: value } : null,
  };
}
export function demoAct(action: EarnAction, amountUsd?: number) {
  const now = Date.now() / 1000;
  const d = useDemoEarn.getState();
  const value = grow(d, now);
  if (action === "deposit") {
    const amt = amountUsd ?? 0;
    const bal = useApp.getState().trading;
    if (!(amt >= 1)) return toast("Stake at least $1");
    if (amt > bal) return toast("Not enough in your trading balance");
    useApp.setState({ trading: bal - amt });
    useDemoEarn.setState({ base: value + amt, since: now });
    toast(`Staked ${fmt(amt)} (demo)`);
  } else if (action === "request") {
    if (d.withdrawal) return toast("A withdrawal is already on its way");
    useDemoEarn.setState({ withdrawal: { valueAtRequest: value, unlockTs: now + COOLDOWN_DAYS * DAY } });
    toast(`Withdrawal started. Ready in ${COOLDOWN_DAYS} days.`);
  } else if (action === "cancel") {
    useDemoEarn.setState({ withdrawal: null });
    toast("Withdrawal cancelled. Your stake keeps earning.");
  } else if (action === "complete") {
    if (!d.withdrawal || now < d.withdrawal.unlockTs) return toast("Not ready yet");
    const pay = Math.min(value, d.withdrawal.valueAtRequest);
    useApp.setState((s) => ({ trading: s.trading + pay }));
    useDemoEarn.setState({ base: 0, since: now, withdrawal: null });
    toast(`${fmt(pay)} back in your trading balance (demo)`);
  }
}
/** Demo only: let the 7-day wait pass. */
export function demoSkipCooldown() {
  const w = useDemoEarn.getState().withdrawal;
  if (w) useDemoEarn.setState({ withdrawal: { ...w, unlockTs: Date.now() / 1000 - 1 } });
}

/* ---------------- live: the vault on Solana ---------------- */
export const fetchStats = () => api<VaultStats>("/vault/stats");
/** Your stake. The unlock time is moved onto this device's clock, since the program counts on the chain's clock. */
export async function fetchMine() {
  const m = await api<MyStake & { enabled?: boolean; withdrawal: (MyStake["withdrawal"] & { secondsLeft?: number }) | null }>(
    "/vault/me",
  );
  const left = m.withdrawal?.secondsLeft;
  if (m.withdrawal && left != null) m.withdrawal = { ...m.withdrawal, unlockTs: Date.now() / 1000 + left };
  return m;
}

/** Build → sign with the user's wallet → relay. Returns true on success. */
export async function liveAct(action: EarnAction, amountUsd?: number) {
  try {
    const { id, transaction } = await api<{ id: string; transaction: string }>("/vault/tx", {
      method: "POST",
      json: { action, amountUsd },
    });
    await api(`/vault/tx/${id}/submit`, { method: "POST", json: { transaction: await sign(transaction) } });
    toast(
      action === "deposit"
        ? `Staked ${fmt(amountUsd ?? 0)}`
        : action === "request"
          ? `Withdrawal started. Ready in ${COOLDOWN_DAYS} days.`
          : action === "cancel"
            ? "Withdrawal cancelled. Your stake keeps earning."
            : "USDC is on its way to your wallet",
    );
    return true;
  } catch (e) {
    toast(`Didn't go through: ${(e as Error).message}`, 5000);
    return false;
  }
}

export const fmt = (v: number, dp = 2) =>
  `$${v.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
export function timeLeft(sec: number) {
  if (sec <= 0) return "ready";
  const d = Math.floor(sec / DAY),
    h = Math.floor((sec % DAY) / 3600),
    m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}
