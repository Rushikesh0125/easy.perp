import { money } from "@easyperp/core";
import { dayCostPer1k, type FundingView, median, useFunding } from "../lib/funding";
import { Ti } from "./Icons";

const pct = (perH: number) => `${perH >= 0 ? "" : "−"}${Math.abs(perH * 100).toFixed(4)}%/h`;
const payOrEarn = (v: number) => (Math.abs(v) < 0.005 ? "about $0" : v > 0 ? `pays ${money(v)}` : `earns ${money(v)}`);

/** Funding here vs the big exchanges, with a plain sentence for the trade's side. Hidden until data arrives. */
export function FundingCheck({
  sym,
  venueId,
  venueLabel,
  kind,
  staticPerH,
  side,
}: {
  sym: string;
  venueId: string;
  venueLabel: string;
  kind: "funding" | "borrow";
  /** The venue's own rate from our market parameters, used when no live rate is available. */
  staticPerH: number;
  side?: "long" | "short";
}) {
  const f = useFunding(sym);
  if (!f || !f.others.length) return null;
  return <FundingTable f={f} venueId={venueId} venueLabel={venueLabel} kind={kind} staticPerH={staticPerH} side={side} />;
}

function FundingTable({
  f,
  venueId,
  venueLabel,
  kind,
  staticPerH,
  side,
}: {
  f: FundingView;
  venueId: string;
  venueLabel: string;
  kind: "funding" | "borrow";
  staticPerH: number;
  side?: "long" | "short";
}) {
  const liveHere = venueId === "phoenix" && f.phoenix ? f.phoenix.perH : null;
  const here = liveHere ?? staticPerH;
  const mid = median(f.others.map((o) => o.perH))!;
  const s = side ?? "long";
  const hereDay = dayCostPer1k(here, s, kind);
  const elseDay = dayCostPer1k(mid, s, "funding");
  const sideWord = s === "long" ? "A long" : "A short";
  return (
    <section className="fcheck" aria-label={`Funding check for ${f.sym}`}>
      <div className="fcheck-h">
        <span
          className="lbl"
          tabIndex={0}
          data-tip={
            kind === "borrow"
              ? `${venueLabel} charges a borrow fee to longs and shorts. The big exchanges use funding instead: one side pays the other every few hours. Shown per hour so you can compare.`
              : "Funding is paid every hour between longs and shorts. When it is positive, longs pay. The big exchanges settle every 1 to 8 hours; all rates are shown per hour."
          }
        >
          Funding check
          <Ti />
        </span>
      </div>
      <p className="fcheck-say">
        {sideWord} of $1,000 held for a day {payOrEarn(hereDay)} on {venueLabel}, and {payOrEarn(elseDay)} at the
        middle of the big exchanges.
      </p>
      <dl className="fcheck-t">
        <div className="here">
          <dt>
            {venueLabel}
            {kind === "borrow" ? " borrow" : liveHere == null ? " (est.)" : ""}
          </dt>
          <dd>{pct(here)}</dd>
        </div>
        {f.others.map((o) => (
          <div key={o.exchange}>
            <dt tabIndex={0} data-tip={`${o.symbol}, settles every ${o.periodH}h. Open interest ${money(o.oi / 1e6, 0)}M.`}>
              {o.label}
            </dt>
            <dd>{pct(o.perH)}</dd>
          </div>
        ))}
      </dl>
      <a
        className="attrib"
        href="https://www.coingecko.com/en/api?utm_source=easyperp&utm_medium=referral"
        target="_blank"
        rel="noopener noreferrer"
      >
        Exchange funding data by CoinGecko
      </a>
    </section>
  );
}
