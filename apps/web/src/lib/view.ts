/* Turns a computed trade into display strings and tooltips. Visual-first: short labels on screen,
   explanations in tooltips. */
import {
  calc,
  clock,
  fmtDur,
  isTrade,
  type Market,
  money,
  px,
  sgn,
  signalBalance,
  signals,
  type Trade,
  type TradeInput,
} from "@easyperp/core";
import type { CSSProperties } from "react";
import { VENUE } from "../store";

const usd = (v: number, dp: number) => `$${px(v, dp)}`;

export function mapVars(pts: [number, number, number, number], nowP?: number): Record<string, string> {
  // Scale on exit/entry/target (and now); the forced-close price can be far away, so it is placed at most
  // a little beyond them instead of squeezing the others together.
  const core = nowP != null ? [pts[1], pts[2], pts[3], nowP] : [pts[1], pts[2], pts[3]];
  const cLo = Math.min(...core),
    cHi = Math.max(...core),
    gap = (cHi - cLo || 1) * 0.35;
  const f = Math.min(Math.max(pts[0], cLo - gap), cHi + gap);
  const lo = Math.min(cLo, f),
    hi = Math.max(cHi, f);
  // The map reads left to right from forced close to target. A short's target is below its entry, so its axis is
  // flipped: otherwise the target and forced-close labels would sit at the wrong ends and spill out of the card.
  const flip = pts[3] < pts[2];
  const pos = (p: number) => {
    const x = ((Math.min(Math.max(p, lo), hi) - lo) / (hi - lo || 1)) * 100;
    return `${(flip ? 100 - x : x).toFixed(1)}%`;
  };
  const o: Record<string, string> = { "--xf": pos(pts[0]), "--xs": pos(pts[1]), "--xe": pos(pts[2]), "--xt": pos(pts[3]) };
  if (nowP != null) o["--xn"] = pos(nowP);
  return o;
}

export type TradeView = ReturnType<typeof tradeView>;

export function tradeView(c: Trade, m: Market, inp: TradeInput, signedIn: boolean) {
  const up = c.g > 0,
    dp = m.dp,
    carryL = VENUE.carryLabel.toLowerCase();
  let why = c.sized
    ? `You chose ${money(c.coll)} of collateral at ${c.lev}×. Closing at your planned exit loses about ${money(c.loss)}, fees included. `
    : inp.mode === "updown"
      ? `Your confidence (${inp.conf}%) puts ${money(c.risk, 0)} of your ${money(inp.budget, 0)} budget at risk. `
      : "";
  if (!c.sized)
    why += `Sized so closing at your planned exit loses about ${money(c.loss)} of your ${money(c.budget, 0)} risk budget, fees included.`;
  if (c.exitMode === "wide" && !c.sized) why += " The wider exit means a smaller position.";
  if (c.cap === "vol") why += ` Capped at ${money(m.cap, 0)}: bigger orders would move the price.`;
  if (c.cap === "bal") why += " Limited by your trading balance.";
  const rr = c.loss > 0 ? Math.max(0, c.net) / c.loss : 0;
  const sig = signals(c, m, VENUE);
  const sb = signalBalance(sig);
  const css = {
    "--lp": `${(c.loss / (c.loss + Math.max(c.net, 0))) * 100}%`,
    "--sg": `${sb.share * 100}%`,
    ...mapVars([c.liq, c.stop, c.entry, c.target]),
  } as CSSProperties;
  const v = {
    dirLabel: `${up ? "Long" : "Short"} ${m.sym}`,
    levBadge: `${c.lev}× · ${money(c.E, 0)}`,
    tipExpo: `Exposure ${money(c.E, 0)} moves with ${m.sym}'s price. You put up ${money(c.coll)} as collateral (${c.lev}×). Gain and loss follow exposure, not collateral.`,
    collShort: money(c.coll, 0),
    gainShort: sgn(c.net, 0),
    lossShort: `−${money(c.loss, 0)}`,
    tipCommit: `Collateral from your trading balance. ${why}`,
    tipTarget: `Estimated gain after fees and ${carryL} if ${m.sym} reaches ${usd(c.target, dp)}.`,
    tipExit: `Estimated loss if your planned exit at ${usd(c.stop, dp)} triggers. Fast moves can fill at a worse price, so this is not a guaranteed maximum.`,
    rr: `${rr.toFixed(1)}×`,
    tipRR: `If right, you gain about ${rr.toFixed(1)}× what you lose if your exit triggers. Estimates after costs.`,
    css,
    mapF: px(c.liq, dp),
    mapS: px(c.stop, dp),
    mapE: px(c.entry, dp),
    mapT: px(c.target, dp),
    entryKind: c.entryMode === "dip" ? "Entry · at dip" : "Entry · now",
    tipMap: `${c.entryMode === "dip" ? `Enters when the price reaches ${usd(c.entry, dp)}` : `Market order now, about ${usd(c.entry, dp)}`}. Planned exit ${usd(c.stop, dp)}. Takes profit at ${usd(c.target, dp)}. Forced close at ${usd(c.liq, dp)}: the venue would close the trade and keep the collateral.`,
    costs: money(c.fees + Math.max(0, c.carry)),
    tipCosts: `Open and close fees ${money(c.fees)} (${(VENUE.feeOpen * 100).toFixed(2)}% each way). ${VENUE.carryLabel} fee over ${fmtDur(c.tEnd)}: about ${money(c.carry)}, charged hourly while the trade is open. If the price stays flat you end at ${sgn(c.flat)}.`,
    interp: {
      up,
      dip: inp.mode === "draw" && c.dip ? usd(c.dip.p, dp) : null,
      target: usd(c.target, dp),
      dur: fmtDur(c.tEnd),
      quick: inp.mode === "updown",
    },
    tipInterp:
      inp.mode === "updown"
        ? `Quick pick: ${up ? "up" : "down"} over ${fmtDur(c.tEnd)}. A typical move that long reaches about ${usd(c.target, dp)}.`
        : c.dip
          ? `You expect ${m.sym} to ${up ? "dip" : "bounce"} to about ${usd(c.dip.p, dp)} first, then ${up ? "reach" : "fall to"} ${usd(c.target, dp)} in about ${fmtDur(c.tEnd)}.`
          : `You expect ${m.sym} to ${up ? "rise" : "fall"} to ${usd(c.target, dp)} in about ${fmtDur(c.tEnd)}.`,
    conflict: !!(c.conflict && inp.mode === "draw"),
    dip: !!(c.dip && inp.mode === "draw"),
    fixDipN: "",
    fixWideN: "",
    keepN: "",
    tipConflict: "",
    tipFixDip: "",
    tipFixWide: "",
    tipKeep: "Keep the trade as drawn. The dip may close it at your planned exit before the move you expect.",
    sigs: sig,
    sigLbl: sb.label,
    target: usd(c.target, dp),
    timeS: fmtDur(c.tEnd),
    belowMin: c.belowMin,
    cta: !signedIn
      ? "Sign in to open demo trade"
      : c.belowMin
        ? `Under ${money(VENUE.minCollateral, 0)} minimum`
        : `Open demo trade · ${money(c.coll, 0)}`,
  };
  if (c.dip) {
    const cd = calc(inp, { entryMode: "dip" }),
      cw = calc(inp, { entryMode: "now", exitMode: "wide" }),
      ck = calc(inp, { entryMode: "now", exitMode: "tight" });
    if (isTrade(cd) && isTrade(cw) && isTrade(ck)) {
      v.fixDipN = money(cd.E, 0);
      v.fixWideN = money(cw.E, 0);
      v.keepN = money(ck.E, 0);
      v.tipConflict = `Your trade could close during the ${up ? "dip" : "bounce"} you drew, before the move you expect. Planned exit ${usd(ck.stop, dp)} is reached around ${clock(c.conflict ? c.conflict.a : 0)}.`;
      v.tipFixDip = `We wait for ${usd(cd.entry, dp)}, then enter. Position ${money(cd.E, 0)}. If the price never gets there, nothing opens and nothing is spent.`;
      v.tipFixWide = `Exit at ${usd(cw.stop, dp)}, beyond your drawn ${up ? "dip" : "bounce"}. Position shrinks to ${money(cw.E, 0)} so the loss at exit stays near ${money(cw.loss, 0)}.`;
    }
  }
  return v;
}
