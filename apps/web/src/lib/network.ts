/* Which network the API trades on. On the test network (a copy of Solana that starts from mainnet) live trades use
   test money, every sign-in comes with $500 of it, and Account has an "Add test funds" button. Read once at start
   from GET /api/health. */
import { create } from "zustand";
import { AUTH_MODE } from "../auth/store";
import { actions, toast, useApp } from "../store";
import { api, refreshBalances } from "./api";

export const useNetwork = create<{ test: boolean }>(() => ({ test: false }));

/** Where live trades settle, for tooltips and receipts. */
export const chainName = (test: boolean) => (test ? "the test network (a copy of Solana)" : "Solana mainnet");

export async function loadNetwork() {
  try {
    const r = await fetch("/api/health");
    if (!r.ok) return;
    const { network } = (await r.json()) as { network?: string };
    if (network !== "test") return;
    useNetwork.setState({ test: true });
    // Phoenix isn't on the test network; trade on Jupiter there.
    if (useApp.getState().venueId !== "jupiter") actions.setVenueId("jupiter");
    // Trading with test money is the point here: start there unless this browser already picked a mode.
    let picked = null;
    try {
      picked = localStorage.getItem("ep.venue");
    } catch {}
    if (AUTH_MODE === "privy" && !picked) useApp.setState({ venueMode: "live" });
  } catch {
    // Unknown: keep the mainnet wording.
  }
}

/** After sign-in: say what test money the wallet got. */
export function welcomeTestFunds(f: { funded: boolean; usdc?: number } | undefined) {
  if (!f?.funded) return;
  toast(`Welcome! You have $${Math.round(f.usdc ?? 500)} in test money to trade with, plus a little SOL for fees.`, 6000);
}

export async function addTestFunds() {
  try {
    const r = await api<{ funded: boolean; usdc: number }>("/fork/fund", { method: "POST" });
    toast(r.funded ? `Done. Your wallet has $${Math.round(r.usdc)} in test money.` : "You already have $500 or more.");
    refreshBalances();
  } catch (e) {
    toast((e as Error).message);
  }
}
