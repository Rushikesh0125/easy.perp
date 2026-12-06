import { clock, MARKETS, money, px, sgn } from "@easyperp/core";
import { ConfirmButton, Metrics, PriceMap } from "../components/Bits";
import { Chart } from "../components/Chart";
import { Icon, Ti } from "../components/Icons";
import { mapVars } from "../lib/view";
import { account, actions, closePos, type Position, useApp, VENUE } from "../store";
import { LivePositions } from "./LivePositions";

export function Positions() {
  const s = useApp();
  if (s.venueMode === "live" && s.user) return <LivePositions />;
  if (!s.user)
    return (
      <div className="page">
        <div className="page-h">
          <h1>Positions</h1>
        </div>
        <div className="signbar">
          <div>
            <b>Sign in to open demo trades</b>
            <span className="muted">Your open trades show here, like the example below.</span>
          </div>
          <button type="button" className="btn pri auto" onClick={account.signIn}>
            Sign in
          </button>
        </div>
        <div className="cards">
          <ExampleCard />
        </div>
      </div>
    );
  return (
    <div className="page">
      <div className="page-h">
        <h1>Positions</h1>
        <span
          className="chipi"
          tabIndex={0}
          data-tip="Demo time runs fast so you can watch a trade play out: 1 second ≈ 3 minutes."
        >
          Demo time ×180
          <Ti />
        </span>
      </div>
      {s.positions.length ? (
        <div className="cards">
          {s.positions.map((p) => (
            <PosCard key={p.id} p={p} />
          ))}
        </div>
      ) : (
        <div className="blank">
          <b>No open trades</b>
          <span className="muted">Draw a trade on the chart to open one.</span>
          <button type="button" className="btn pri auto" onClick={() => actions.setTab("trade")}>
            <Icon n="pen" /> Draw a trade
          </button>
        </div>
      )}
      <div className="page-h mt8">
        <h2 className="h-sub">Receipts</h2>
      </div>
      {s.receipts.length ? (
        <div className="rlist">
          {s.receipts
            .slice()
            .reverse()
            .map((r) => (
              <button type="button" key={r.id} className="rrow" onClick={() => actions.set({ receiptId: r.id, toast: null })}>
                <span className="pill">
                  {r.dir === "up" ? "Long" : "Short"} {r.sym}
                </span>
                <span className="muted fs-s">
                  {r.reasonLbl} · {r.closedClock}
                </span>
                <b className={`num16 ${r.net >= 0 ? "g" : "l"}`}>{sgn(r.net)}</b>
                <span aria-hidden="true">›</span>
              </button>
            ))}
        </div>
      ) : (
        <p className="muted m0">Closed trades show a receipt here.</p>
      )}
    </div>
  );
}

const EXAMPLE_VARS = mapVars([150.2, 165.5, 170, 182], 172) as React.CSSProperties;

/** A greyed, static example of an open position, shown behind the sign-in prompt. */
function ExampleCard() {
  return (
    <article className="panel pcard ghost" inert style={EXAMPLE_VARS} aria-label="Example position">
      <div className="pc-h">
        <span className="extag">Example</span>
        <span className="pill">Long SOL</span>
        <span className="chipi">5× · $2,000</span>
        <span className="state live ml-auto">
          <i />
          <span>Position open</span>
        </span>
      </div>
      <div className="pc-b">
        <Metrics
          commit="$400"
          gain="+$38.20"
          loss="$2.10"
          labels={["Committed", "Net now", "Costs paid"]}
          cls={["", "g", ""]}
          tips={{ commit: "", target: "", exit: "" }}
        />
        <PriceMap now tip="" entryKind="Entry" e="170.00" t="182.00" f="150.20" s="165.50" />
      </div>
    </article>
  );
}

function PosCard({ p }: { p: Position }) {
  const m = MARKETS[p.sym]!;
  const nowP = p.actual[p.tick]!.p;
  // Parts closed at targets are locked in; the rest moves with the price.
  const closedShare = p.targets.reduce((a, t) => a + (t.hit ? t.share : 0), 0);
  const gross =
    p.targets.reduce((a, t) => a + (t.hit ? (p.E * t.share * p.g * (t.p - p.entryPrice)) / p.entryPrice : 0), 0) +
    (p.E * (1 - closedShare) * p.g * (nowP - p.entryPrice)) / p.entryPrice;
  const closeFee = p.E * VENUE.feeClose;
  const net = gross - p.feeOpen - closeFee - p.carryPaid;
  const carryL = VENUE.carryLabel.toLowerCase();
  const costsTip = `Open fee ${money(p.feeOpen)}. ${VENUE.carryLabel} fee so far ${money(Math.abs(p.carryPaid))} over ${p.carryN} hour${p.carryN === 1 ? "" : "s"}. Closing will add about ${money(closeFee)} in fees.`;
  const usd = (v: number) => `$${px(v, m.dp)}`;
  return (
    <article className="panel pcard" style={mapVars([p.liq, p.stop, p.entryPrice, p.target], nowP) as React.CSSProperties}>
      <div className="pc-h">
        <span className="pill">
          {p.dir === "up" ? "Long" : "Short"} {p.sym}
        </span>
        <span className="chipi" tabIndex={0} data-tip={`Exposure ${money(p.E, 0)}, collateral ${money(p.coll)} at ${p.lev}×.`}>
          {p.lev}× · {money(p.E, 0)}
          <Ti />
        </span>
        <span className={`state ${p.state === "exit" ? "exit" : "live"} ml-auto`}>
          <i />
          <span>{p.state === "exit" ? "Exit submitted" : "Position open"}</span>
        </span>
      </div>
      <div className="pc-b">
        <Chart
          id={`pc-${p.id}`}
          className="minichart"
          label="Your drawn path, dashed, against the actual price"
          opts={{
            m: { price: p.entryPrice, dp: m.dp },
            hist: p.hist,
            tMin: -2,
            tMax: Math.max(6, p.path[p.path.length - 1]!.t + 0.5),
            path: p.path,
            faint: true,
            actual: p.actual.slice(0, p.tick + 1),
            c: {
              g: p.g,
              stop: p.stop,
              entry: p.entryPrice,
              target: p.target,
              liq: p.liq,
              entryMode: "now",
              targets: p.targets.filter((t) => !t.hit),
            },
            levels: true,
            mode: "pos",
            small: true,
            room: 0.02,
            base: p.base,
            nowLabel: "Open",
          }}
        />
        <Metrics
          commit={money(p.coll, 0)}
          gain={sgn(net, 2)}
          loss={money(p.feeOpen + Math.max(0, p.carryPaid))}
          labels={["Committed", "Net now", "Costs paid"]}
          cls={["", net >= 0 ? "g" : "l", ""]}
          tips={{
            commit: "Collateral moved from your trading balance.",
            target: `What you would get if you closed now, after fees and ${carryL} so far. Estimate.`,
            exit: costsTip,
          }}
        />
        <PriceMap
          now
          tip={`Now ${usd(nowP)}. Entry ${usd(p.entryPrice)}. Planned exit ${usd(p.stop)}. Target ${usd(p.target)}. Forced close ${usd(p.liq)}.`}
          entryKind="Entry"
          e={px(p.entryPrice, m.dp)}
          t={px(p.target, m.dp)}
          f={px(p.liq, m.dp)}
          s={px(p.stop, m.dp)}
        />
        <div className="row jsb">
          <span className="mono muted fs-xs">
            Opened {clock(0, p.base)} · now {clock(p.tNow, p.base)}
          </span>
          <ConfirmButton
            className="btn sm"
            disabled={p.state !== "open"}
            confirm={`Close at ${usd(nowP)}`}
            onConfirm={() => closePos(p.id, "manual")}
          >
            {p.state === "exit" ? "Closing…" : "Close position"}
          </ConfirmButton>
        </div>
      </div>
    </article>
  );
}
