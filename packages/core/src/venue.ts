import type { VenueParams } from "./types";

/** Jupiter Perps (JLP pool) as documented Nov 2026: 0.06% open/close, price impact, hourly borrow fee
 *  on both sides, no funding, $10 minimum collateral. Values read from mainnet 2026-11-20 (packages/jupiter
 *  `pnpm read`); live mode will read them from the pool instead. */
export const JUPITER: VenueParams = {
  id: "jupiter",
  label: "Jupiter Perps",
  feeOpen: 0.0006,
  feeOpenLimit: 0.0006,
  feeClose: 0.0006,
  impact: 0.0001,
  carryKind: "borrow",
  carryLabel: "Borrow",
  mmr: 0.002,
  minCollateral: 10,
  maxLev: 500,
};

/** Phoenix Perps (Ellipsis Labs order book) as read from its API on 2026-12-08: 0.035% taker / 0.005% maker,
 *  hourly funding (base 0.01% per 8 hours paid by longs), max leverage 25x (SOL, ETH) and 40x (BTC), maintenance
 *  margin half the initial margin at max leverage. No venue minimum beyond one lot; $5 is our own floor. */
const PHX_FUNDING = 0.0000125;
export const PHOENIX: VenueParams = {
  id: "phoenix",
  label: "Phoenix Perps",
  feeOpen: 0.00035,
  feeOpenLimit: 0.00005,
  feeClose: 0.00035,
  impact: 0.0003,
  carryKind: "funding",
  carryLabel: "Funding",
  mmr: 0.02,
  minCollateral: 5,
  maxLev: 25,
  bySym: {
    SOL: { carry: PHX_FUNDING, cap: 60_000, maxLev: 25, mmr: 0.5 / 25 },
    ETH: { carry: PHX_FUNDING, cap: 40_000, maxLev: 25, mmr: 0.5 / 25 },
    BTC: { carry: PHX_FUNDING, cap: 150_000, maxLev: 40, mmr: 0.5 / 40 },
  },
};

/** Venues a user can pick. The first is the default. */
export const VENUES: VenueParams[] = [PHOENIX, JUPITER];
export type VenueId = "phoenix" | "jupiter";
export const venueById = (id: string | null | undefined): VenueParams => VENUES.find((v) => v.id === id) ?? VENUES[0]!;

/** A market's values on a venue: its carry rate and depth, and the venue's leverage and margin for it. */
export function onVenue(V: VenueParams, m: { sym: string; carry: number; cap: number }) {
  const o = V.bySym?.[m.sym];
  return { carry: o?.carry ?? m.carry, cap: o?.cap ?? m.cap, maxLev: o?.maxLev ?? V.maxLev, mmr: o?.mmr ?? V.mmr };
}

/** Most collateral one live order may use (USD). The API refuses more; the app stops the size there. */
export const LIVE_MAX_COLLATERAL = 1000;

/** The prototype's generic order-book venue. Kept so tests can reproduce the prototype's numbers. */
export const LEGACY_SIM: VenueParams = {
  id: "legacy",
  label: "Simulated perp venue",
  feeOpen: 0.0005,
  feeOpenLimit: 0.0002,
  feeClose: 0.0005,
  impact: 0.0015,
  carryKind: "funding",
  carryLabel: "Funding",
  mmr: 0.006,
  minCollateral: 0,
  maxLev: 50,
};
