/* Positions in live mode: real Jupiter positions tracked by the server, with a live mark price. */
import { JUPITER, MARKETS, money, px, sgn } from "@easyperp/core";
import { useCallback, useEffect, useState } from "react";
import { ConfirmButton, Metrics, PriceMap } from "../components/Bits";
import { Icon, Ti } from "../components/Icons";
import { type CoverageView, closeLive, fetchLivePositions, type LivePosition, type LiveReceipt, protect } from "../lib/live";
import { shareCard } from "../lib/share";
import { mapVars } from "../lib/view";
import { actions } from "../store";

export function LivePositions() {
  const [data, setData] = useState<{ positions: LivePosition[]; receipts: LiveReceipt[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchLivePositions()
      .then((d) => {
        setData(d);
        setErr(null);
      })
      .catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);
  const act = async (id: string, f: (id: string) => Promise<boolean>) => {
    setBusy(id);
    await f(id);
    setBusy(null);
    load();
  };

  return (
    <div className="page">
      <div className="page-h">
        <h1>Positions</h1>
        <span
          className="chipi"
          tabIndex={0}
          data-tip="Real positions on Jupiter Perps (Solana mainnet). Prices update every few seconds."
        >
          Live · Jupiter
          <Ti />
        </span>
      </div>
      {err && (
        <div className="row" role="alert">
          <span className="muted">Couldn't load positions: {err.replace(/\.$/, "")}. It retries every few seconds.</span>
          <button type="button" className="btn sm" onClick={load}>
            Try now
          </button>
        </div>
      )}
      {!data ? (
        <p className="muted" style={{ margin: 0 }}>
          Loading…
        </p>
      ) : data.positions.length ? (
        <div className="cards">
          {data.positions.map((p) => (
            <LiveCard
              key={p.id}
              p={p}
              busy={busy === p.id}
              onProtect={() => act(p.id, protect)}
              onClose={() => act(p.id, closeLive)}
            />
          ))}
        </div>
      ) : (
        <div className="blank">
          <b>No open live trades</b>
          <span className="muted">Draw a trade on the chart to open one.</span>
          <button type="button" className="btn pri" style={{ width: "auto" }} onClick={() => actions.setTab("trade")}>
            <Icon n="pen" /> Draw a trade
          </button>
        </div>
      )}
      <div className="page-h" style={{ marginTop: 8 }}>
        <h2 className="h-sub">Receipts</h2>
      </div>
      {data?.receipts.length ? (
        <div className="rlist">
          {data.receipts.map((r) => (
            <div key={r.id}>
              <button
                type="button"
                className="rrow"
                onClick={() => setOpen(open === r.id ? null : r.id)}
                aria-expanded={open === r.id}
              >
                <span className="pill">
                  {r.dir === "up" ? "Long" : "Short"} {r.sym}
                </span>
                <span className="muted" style={{ fontSize: 13 }}>
                  {{ manual: "You closed it", target: "Target reached", exit: "Planned exit", liq: "Forced close" }[r.reason] ??
                    r.reason}{" "}
                  · {new Date(r.closedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
                <b className={r.net >= 0 ? "g" : "l"} style={{ fontStretch: "115%", fontSize: 16 }}>
                  {sgn(r.net)}
                </b>
                <span aria-hidden="true">{open === r.id ? "–" : "›"}</span>
              </button>
              {open === r.id && <LiveReceiptView r={r} />}
            </div>
          ))}
        </div>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          Closed trades show a receipt here.
        </p>
      )}
    </div>
  );
}

function LiveCard({
  p,
  busy,
  onProtect,
  onClose,
}: {
  p: LivePosition;
  busy: boolean;
  onProtect: () => void;
  onClose: () => void;
}) {
  const dp = MARKETS[p.sym]?.dp ?? 2;
  const g = p.dir === "up" ? 1 : -1;
  const mark = p.mark ?? p.entry;
  const net = (p.sizeUsd * g * (mark - p.entry)) / p.entry - p.sizeUsd * (JUPITER.feeOpen + JUPITER.feeClose);
  const usd = (v: number) => `$${px(v, dp)}`;
  return (
    <article className="panel pcard" style={mapVars([p.liq, p.stop, p.entry, p.target], mark) as React.CSSProperties}>
      <div className="pc-h">
        <span className="pill">
          {p.dir === "up" ? "Long" : "Short"} {p.sym}
        </span>
        <span className="chipi" tabIndex={0} data-tip={`Exposure ${money(p.sizeUsd, 0)}, collateral ${money(p.collUsd)}.`}>
          {(p.sizeUsd / p.collUsd).toFixed(1)}× · {money(p.sizeUsd, 0)}
          <Ti />
        </span>
        <span className={`state ${p.state === "exit" ? "exit" : "live"}`} style={{ marginLeft: "auto" }}>
          <i />
          <span>{p.state === "exit" ? "Exit submitted" : "Position open"}</span>
        </span>
      </div>
      <div className="pc-b">
        {!p.protected && p.state === "open" && (
          <div className="cflag" style={{ justifyContent: "space-between", width: "100%" }}>
            <span>
              <Icon n="warn" /> Exit and target are not on chain yet
            </span>
            <button type="button" className="btn sm" onClick={onProtect} disabled={busy}>
              {busy ? "Approving…" : "Set them"}
            </button>
          </div>
        )}
        {p.needs === "close" && p.state === "open" && (
          <div className="cflag" style={{ justifyContent: "space-between", width: "100%" }}>
            <span>
              <Icon n="warn" /> {p.closeError ?? "Your trade time is up"}
            </span>
            <button type="button" className="btn sm" onClick={onClose} disabled={busy}>
              {p.closeError ? "Close again" : "Close now"}
            </button>
          </div>
        )}
        {p.coverage && <CoverageLine c={p.coverage} />}
        <Metrics
          commit={money(p.collUsd, 0)}
          gain={sgn(net, 2)}
          loss={usd(mark)}
          labels={["Committed", "Net now", "Price now"]}
          cls={["", net >= 0 ? "g" : "l", ""]}
          tips={{
            commit: "USDC collateral held by Jupiter for this position.",
            target: "Estimate if you closed now: price result minus open and close fees. Borrow fees so far are not included.",
            exit: "Live mark price.",
          }}
        />
        <PriceMap
          now
          tip={`Now ${usd(mark)}. Entry ${usd(p.entry)}. Planned exit ${usd(p.stop)}. Target ${usd(p.target)}. Forced close about ${usd(p.liq)}.`}
          entryKind="Entry"
          e={px(p.entry, dp)}
          t={px(p.target, dp)}
          f={px(p.liq, dp)}
          s={px(p.stop, dp)}
        />
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <ConfirmButton
            className="btn sm"
            disabled={p.state !== "open" || busy}
            confirm={`Close now · ${sgn(net, 2)}`}
            onConfirm={onClose}
          >
            {p.state === "exit" ? "Closing…" : busy ? "Approving…" : "Close position"}
          </ConfirmButton>
        </div>
      </div>
    </article>
  );
}

/** Funding vault status for a position's first 24h of borrow fees. */
function CoverageLine({ c }: { c: CoverageView }) {
  const left = c.state === "active" ? Math.max(0, c.endsAt - Date.now() / 1000) : 0;
  const hours = Math.floor(left / 3600),
    mins = Math.floor((left % 3600) / 60);
  const [text, tip, cls] =
    c.state === "active"
      ? [
          `Borrow fee covered · ${hours > 0 ? `${hours}h ${mins}m` : `${mins}m`} left`,
          "Jupiter's borrow fee for this position's first 24 hours is paid back to your wallet in USDC, after 24 hours or when you close.",
          "g",
        ]
      : c.state === "settling"
        ? ["Borrow fee covered · paying back", "The 24 hours are over. The refund is on its way to your wallet.", "g"]
        : c.state === "paid"
          ? [
              c.paid != null ? `Borrow fee paid back · ${money(c.paid, 2)}` : "Borrow fee paid back",
              "Sent to your wallet in USDC by the easy.perp funding vault.",
              "g",
            ]
          : ["Borrow fee not covered", c.reason, ""];
  return (
    <span className={`chipi cov ${cls}`} tabIndex={0} data-tip={tip} style={{ alignSelf: "flex-start" }}>
      <Icon n={c.state === "none" ? "x" : "check"} /> {text}
    </span>
  );
}

function LiveReceiptView({ r }: { r: LiveReceipt }) {
  const dp = MARKETS[r.sym]?.dp ?? 2;
  return (
    <div className="panel" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="kv">
        <span>Entry → exit (approx.)</span>
        <span>
          ${px(r.entry, dp)} → ${px(r.exit, dp)}
        </span>
        <span>Exposure</span>
        <span>{money(r.sizeUsd, 0)}</span>
      </div>
      <div className="recon">
        <div>
          <span>Price movement result (est.)</span>
          <b className={r.priceResult >= 0 ? "g" : "l"}>{sgn(r.priceResult)}</b>
        </div>
        <div>
          <span>Trading fees (est.)</span>
          <b className="l">−{money(r.fees)}</b>
        </div>
        <div>
          <span>Borrow and price impact (implied)</span>
          <b className={r.borrow > 0 ? "l" : "g"}>
            {r.borrow > 0 ? "−" : "+"}
            {money(Math.abs(r.borrow))}
          </b>
        </div>
        <div className="net">
          <span>Net result (from Jupiter)</span>
          <b className={r.net >= 0 ? "g" : "l"}>{sgn(r.net)}</b>
        </div>
      </div>
      <div className="kv">
        <span className="tot">Back to your wallet</span>
        <span className="tot">{money(r.returned)} USDC</span>
        {r.borrowRefund != null && r.borrowRefund > 0 && (
          <>
            <span
              tabIndex={0}
              data-tip="Sent separately by the easy.perp funding vault: your first 24 hours of Jupiter borrow fees."
            >
              Plus borrow fee paid back <Ti />
            </span>
            <span className="g">+{money(r.borrowRefund, 2)} USDC</span>
          </>
        )}
      </div>
      <button
        type="button"
        className="btn sm"
        style={{ width: "auto", alignSelf: "flex-start" }}
        onClick={() =>
          shareCard({
            title: `${r.dir === "up" ? "Long" : "Short"} ${r.sym}`,
            result: `${sgn(r.net)} · ${r.collUsd ? `${r.net >= 0 ? "+" : "−"}${Math.abs((r.net / r.collUsd) * 100).toFixed(1)}%` : ""}`,
            good: r.net >= 0,
            sub: `Live on Jupiter Perps · $${px(r.entry, 2)} → $${px(r.exit, 2)}`,
            who: "easy.perp trader",
            path: [{ t: 0, p: r.entry }],
            actual: [
              { t: 0, p: r.entry },
              { t: 1, p: r.exit },
            ],
          })
        }
      >
        <Icon n="arrow" /> Share
      </button>
      {r.txSig && (
        <a className="link" href={`https://solscan.io/tx/${r.txSig}`} target="_blank" rel="noreferrer" style={{ fontSize: 12.5 }}>
          View close transaction on Solscan
        </a>
      )}
    </div>
  );
}
