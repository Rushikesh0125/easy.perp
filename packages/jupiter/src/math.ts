/* Pool math ported from the community reference (julianfssen/jupiter-perps-anchor-idl-parsing), on bigint. */
import { BPS, DEBT_POWER, HOURS_PER_YEAR, RATE_POWER, USD_DECIMALS } from "./constants";
import type { Custody } from "./generated";

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const divCeil = (a: bigint, b: bigint) => (a + b - 1n) / b;

export const usd = (v: bigint) => Number(v) / 10 ** USD_DECIMALS;

function debt(c: Custody) {
  return divCeil(max(c.debt - c.borrowLendInterestsAccured, 0n), DEBT_POWER);
}
export const owned = (c: Custody) => c.assets.owned + debt(c);
export const locked = (c: Custody) => c.assets.locked + debt(c);

/** Utilization of the custody (0–1). */
export function utilization(c: Custody) {
  const o = owned(c),
    l = locked(c);
  return o > 0n && l > 0n ? Number((l * RATE_POWER) / o) / Number(RATE_POWER) : 0;
}

/** Hourly borrow rate as a fraction of position size (jump-rate curve, or linear if legacy funding is set). */
export function hourlyBorrowRate(c: Custody): number {
  const o = owned(c),
    l = locked(c);
  if (c.fundingRateState.hourlyFundingDbps !== 0n) {
    const hourly = (c.fundingRateState.hourlyFundingDbps * RATE_POWER) / 100_000n;
    return Number(o > 0n && l > 0n ? divCeil(l * hourly, o) : 0n) / Number(RATE_POWER);
  }
  const { minRateBps, maxRateBps, targetRateBps, targetUtilizationRate } = c.jumpRateState;
  const u = o > 0n && l > 0n ? (l * RATE_POWER) / o : 0n;
  let yearly: bigint;
  if (u <= targetUtilizationRate) {
    yearly = ((divCeil((targetRateBps - minRateBps) * u, targetUtilizationRate) + minRateBps) * RATE_POWER) / BPS;
  } else {
    const denom = max(0n, RATE_POWER - targetUtilizationRate);
    if (denom === 0n) throw new Error("bad jump-rate state");
    yearly =
      ((divCeil(max(0n, maxRateBps - targetRateBps) * max(0n, u - targetUtilizationRate), denom) + targetRateBps) * RATE_POWER) /
      BPS;
  }
  return Number(yearly / HOURS_PER_YEAR) / Number(RATE_POWER);
}

/** Open/close base fee as a fraction (e.g. 0.0006). */
export const openFee = (c: Custody) => Number(c.increasePositionBps) / 10_000;
export const closeFee = (c: Custody) => Number(c.decreasePositionBps) / 10_000;

/** Linear price-impact fee fraction for a trade size in USD (docs: ceil(size × 10,000 / scalar) bps). */
export function linearImpact(c: Custody, sizeUsd: number) {
  const size = BigInt(Math.round(sizeUsd * 10 ** USD_DECIMALS));
  const scalar = c.pricing.tradeImpactFeeScalar;
  if (scalar === 0n) return 0;
  return Number(divCeil(size * BPS, scalar)) / 10_000;
}
