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
