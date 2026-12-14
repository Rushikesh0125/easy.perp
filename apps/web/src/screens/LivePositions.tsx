/* Positions in live mode, for every venue: Jupiter positions tracked by the server and Phoenix positions read from
   the Phoenix account, shown the same way. Each card's venue tag says where it is. */
import { MARKETS, money, type Pt, px, sgn, venueById } from "@easyperp/core";
import { useCallback, useEffect, useState } from "react";
import { ConfirmButton, Metrics, PriceMap, Skeleton, VenueTag } from "../components/Bits";
import { Chart } from "../components/Chart";
import { Icon, Ti } from "../components/Icons";
import { crowd } from "../lib/crowd";
import {
  type CoverageView,
  cancelDip,
  closeLive,
  fetchLivePositions,
  type LivePosition,
  type LiveReceipt,
  livePath,
  type OpeningOrder,
  protect,
  receiptPrices,
  type WaitingOrder,
} from "../lib/live";
import { useNetwork } from "../lib/network";
import { cancelPhoenix, closePhoenix, fetchPhoenix, type PhxAccountView, phoenixAsLive, refreshPhoenix } from "../lib/phoenix";
import { shareCard } from "../lib/share";
import { mapVars } from "../lib/view";
import { actions, useApp } from "../store";

export function LivePositions() {
  const [jup, setJup] = useState<Awaited<ReturnType<typeof fetchLivePositions>> | null>(null);
  const [phx, setPhx] = useState<PhxAccountView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const onPhoenix = useApp((s) => s.venueId === "phoenix");
  const load = useCallback(() => {
    // Jupiter from our server; Phoenix from the Phoenix account. When Phoenix is the trading venue, refreshPhoenix
    // also keeps the header balance and close detection current. A failure on one venue doesn't hide the other.
    const errs: string[] = [];
    const fail = (venue: string) => (e: unknown) => {
      errs.push(`${venue}: ${(e as Error).message.replace(/\.$/, "")}`);
    };
    Promise.all([
      fetchLivePositions().then(setJup, fail("Jupiter")),
      (onPhoenix ? refreshPhoenix() : fetchPhoenix()).then(setPhx, fail("Phoenix")),
    ]).then(() => setErr(errs.length ? errs.join("; ") : null));
  }, [onPhoenix]);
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
  const phxLive = phx ? phoenixAsLive(phx) : { positions: [], waiting: [] };
  const data =
    jup || phx
      ? {
          positions: [...(jup?.positions ?? []), ...phxLive.positions],
          waiting: [...(jup?.waiting ?? []), ...phxLive.waiting],
          receipts: jup?.receipts ?? [],
        }
      : null;

  return (
    <div className="page">
      <div className="page-h">
        <h1>Positions</h1>
        <span
          className="chipi"
          tabIndex={0}
          data-tip={`${useNetwork.getState().test ? "Positions on the test network, paid with test money" : "Real positions on Solana mainnet"}, on every venue you trade on. Each card's tag says where it is. Prices update every few seconds.`}
        >
          Live
          <Ti />
        </span>
      </div>
      {err && (
        <div className="row" role="alert">
          <span className="muted">Couldn't load positions ({err}). It retries every few seconds.</span>
          <button type="button" className="btn sm" onClick={load}>
            Try now
          </button>
        </div>
      )}
      {!!jup?.opening?.length && (
        <div className="cards">
          {jup.opening.map((o) => (
            <OpeningCard key={o.id} o={o} />
          ))}
        </div>
      )}
      {!!data?.waiting?.length && (
        <div className="cards">
          {data.waiting.map((w) => (
            <WaitingCard
              key={w.id}
              w={w}
              busy={busy === w.id}
              onCancel={() => act(w.id, w.venue === "phoenix" ? () => cancelPhoenix(w.sym) : cancelDip)}
            />
          ))}
        </div>
      )}
      {!data ? (
        <Skeleton rows={2} size="l" label="Loading positions" />
      ) : data.positions.length ? (
        <div className="cards">
          {data.positions.map((p) => (
            <LiveCard
              key={p.id}
              p={p}
              busy={busy === p.id}
              onProtect={() => act(p.id, protect)}
              onClose={() => act(p.id, p.venue === "phoenix" ? () => closePhoenix(p.sym) : closeLive)}
            />
          ))}
        </div>
      ) : (
        <div className="blank">
          <b>{data.waiting?.length || jup?.opening?.length ? "Nothing open yet" : "No open live trades"}</b>
          <span className="muted">Draw a trade on the chart to open one.</span>
          <button type="button" className="btn pri auto" onClick={() => actions.setTab("trade")}>
            <Icon n="pen" /> Draw a trade
          </button>
        </div>
      )}
      <div className="page-h mt8">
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
                <VenueTag v="jupiter" />
                <span className="muted fs-s">
                  {{ manual: "You closed it", target: "Target reached", exit: "Planned exit", liq: "Forced close" }[r.reason] ??
                    r.reason}{" "}
                  · {new Date(r.closedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
                <b className={`num16 ${r.net >= 0 ? "g" : "l"}`}>{sgn(r.net)}</b>
                <span aria-hidden="true">{open === r.id ? "–" : "›"}</span>
              </button>
              {open === r.id && <LiveReceiptView r={r} />}
            </div>
          ))}
        </div>
      ) : (
        <p className="muted m0">Closed trades show a receipt here.</p>
      )}
    </div>
  );
}

/** An order that was sent and is still opening. Nothing to do but wait: it opens, or the money goes back. */
function OpeningCard({ o }: { o: OpeningOrder }) {
  return (
    <article className="panel pcard" aria-live="polite">
      <div className="pc-h">
        <span className="pill">
          {o.dir === "up" ? "Long" : "Short"} {o.sym}
        </span>
        <VenueTag v="jupiter" />
        <span className="chipi">
          {(o.sizeUsd / o.collUsd).toFixed(1)}× · {money(o.sizeUsd, 0)}
        </span>
        <span className="state exit ml-auto">
          <i />
          <span>{o.slow ? "Taking longer than usual" : "Opening"}</span>
        </span>
      </div>
      <div className="pc-b">
        <p className="muted fs-s m0">
          {o.slow
            ? `The market is busy, so this is slower than usual. Your money is safe: it either opens or the ${money(o.collUsd)} goes back to your wallet on its own.`
            : "This usually takes a few seconds."}
        </p>
      </div>
    </article>
  );
}

/** A dip entry waiting for its price: signed, held by our watcher, cancellable until it fires. */
function WaitingCard({ w, busy, onCancel }: { w: WaitingOrder; busy: boolean; onCancel: () => void }) {
  const dp = MARKETS[w.sym]?.dp ?? 2;
  const usd = (v: number) => `$${px(v, dp)}`;
  const away = w.mark ? Math.abs(w.mark - w.trigger) / w.mark : null;
  const until = new Date(w.expiresAt * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const lv = (v: number | null) => (v != null ? usd(v) : "—");
  return (
    <article className="panel pcard">
      <div className="pc-h">
        <span className="pill">
          {w.dir === "up" ? "Long" : "Short"} {w.sym}
        </span>
        <VenueTag v={w.venue ?? "jupiter"} />
        <span
          className="chipi"
          tabIndex={0}
          data-tip={`Exposure ${money(w.sizeUsd, 0)}${w.collUsd != null ? `, collateral ${money(w.collUsd)}` : ""}.`}
        >
          {w.collUsd != null ? `${(w.sizeUsd / w.collUsd).toFixed(1)}× · ` : ""}
          {money(w.sizeUsd, 0)}
          <Ti />
        </span>
        <span className="state exit ml-auto">
          <i />
          <span>Waiting for the dip</span>
        </span>
      </div>
      <div className="pc-b">
        <p className="m0">
          Enters at <b>{usd(w.trigger)}</b>
          {w.mark != null && away != null && (
            <span className="muted">
              {" "}
              · now {usd(w.mark)}, {(away * 100).toFixed(1)}% away
            </span>
          )}
        </p>
        <p className="muted fs-s m0">
          {w.venue === "phoenix"
            ? `Rests on Phoenix's book until it fills or you cancel it. Exit ${lv(w.stop)} and target ${lv(w.target)} are attached and start when it fills. Its collateral waits in your Phoenix balance.`
            : `Waits until ${until}. Then exit ${lv(w.stop)} and target ${lv(w.target)} go on chain. Nothing leaves your wallet before it enters.`}
        </p>
        {w.error && (
          <p className="cflag m0">
            <Icon n="warn" /> Last try: {w.error}
          </p>
        )}
        <div className="row jend">
          <ConfirmButton className="btn sm" disabled={busy} confirm="Cancel this order" onConfirm={onCancel}>
            {busy ? "Cancelling…" : "Cancel"}
          </ConfirmButton>
        </div>
      </div>
    </article>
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
  const V = venueById(p.venue ?? "jupiter");
  const phx = V.id === "phoenix";
  const net = (p.sizeUsd * g * (mark - p.entry)) / p.entry - p.sizeUsd * (V.feeOpen + V.feeClose) + (p.funding ?? 0);
  const usd = (v: number) => `$${px(v, dp)}`;
  return (
    <article className="panel pcard" style={mapVars([p.liq, p.stop, p.entry, p.target], mark) as React.CSSProperties}>
      <div className="pc-h">
        <span className="pill">
          {p.dir === "up" ? "Long" : "Short"} {p.sym}
        </span>
        <VenueTag v={p.venue ?? "jupiter"} />
        <span
          className="chipi"
          tabIndex={0}
          data-tip={`Exposure ${money(p.sizeUsd, 0)}${p.collUsd != null ? `, collateral ${money(p.collUsd)}` : ""}.${phx ? " Phoenix backs it with your whole Phoenix balance (cross margin)." : ""}`}
        >
          {p.collUsd != null ? `${(p.sizeUsd / p.collUsd).toFixed(1)}× · ` : ""}
          {money(p.sizeUsd, 0)}
          <Ti />
        </span>
        <span className={`state ${p.state === "exit" ? "exit" : "live"} ml-auto`}>
          <i />
          <span>{p.state === "exit" ? "Exit submitted" : "Position open"}</span>
        </span>
      </div>
      <div className="pc-b">
        {!p.protected && p.state === "open" && (
          <div className="cflag jsb w100">
            {phx ? (
              // Phoenix attaches exit and target when the trade opens; there is no separate step to add them.
              <span>
                <Icon n="warn" /> No exit or target on Phoenix. Close it here when you're done.
              </span>
            ) : (
              <>
                <span>
                  <Icon n="warn" /> Exit and target are not on chain yet
                </span>
                <button type="button" className="btn sm" onClick={onProtect} disabled={busy}>
                  {busy ? "Approving…" : "Set them"}
                </button>
              </>
            )}
          </div>
        )}
        {p.needs === "close" && p.state === "open" && (
          <div className="cflag jsb w100">
            <span>
              <Icon n="warn" /> {p.closeError ?? "Your trade time is up"}
            </span>
            <button type="button" className="btn sm" onClick={onClose} disabled={busy}>
              {p.closeError ? "Close again" : "Close now"}
            </button>
          </div>
        )}
        <LiveChart p={p} mark={mark} />
        {p.coverage && <CoverageLine c={p.coverage} />}
        <Metrics
          commit={p.collUsd != null ? money(p.collUsd, 0) : usd(p.entry)}
          gain={sgn(net, 2)}
          loss={usd(mark)}
          labels={[p.collUsd != null ? "Committed" : "Entry", "Net now", "Price now"]}
          cls={["", net >= 0 ? "g" : "l", ""]}
          tips={{
            commit:
              p.collUsd == null
                ? `Average entry price on ${V.label}.`
                : phx
                  ? "Collateral this trade was sized for. Phoenix holds it in your Phoenix balance, which backs all your Phoenix trades."
                  : "USDC collateral held by Jupiter for this position.",
            target: phx
              ? "Estimate if you closed now: price result minus Phoenix's taker fees both ways, plus funding so far."
              : "Estimate if you closed now: price result minus open and close fees. Borrow fees so far are not included.",
            exit: "Live mark price.",
          }}
        />
        {p.funding != null && <p className="muted fs-s m0">Funding so far {sgn(p.funding, 2)}.</p>}
        {(p.protected || !phx) && (
          <PriceMap
            now
            tip={`Now ${usd(mark)}. Entry ${usd(p.entry)}. Planned exit ${usd(p.stop)}. Target ${usd(p.target)}. Forced close about ${usd(p.liq)}.`}
            entryKind="Entry"
            e={px(p.entry, dp)}
            t={px(p.target, dp)}
            f={px(p.liq, dp)}
            s={px(p.stop, dp)}
          />
        )}
        <div className="row jend">
          <button
            type="button"
            className="btn sm"
            onClick={() => crowd.postLive(p)}
            data-tip="Share this trade's line in Crowd so others can take it, starting from today's price. Only the shape is shared, not your size."
          >
            <Icon n="crowd" /> Post to Crowd
          </button>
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

/** The trade on a small chart: real price before and since the open, your drawn line (when it was drawn in this
    browser) and the exit, target and forced-close levels. Time 0 is the open. Also used by Phoenix positions. */
export function LiveChart({
  p,
  mark,
}: {
  p: Pick<LivePosition, "id" | "sym" | "dir" | "entry" | "stop" | "target" | "liq" | "openedAt">;
  mark: number;
}) {
  useApp((s) => s.mktVer); // redraw on every price tick
  const m = MARKETS[p.sym];
  if (!m) return null;
  const tOpen = Math.min(0, (p.openedAt - Date.now() / 1000) / 3600); // hours before now, ≤ 0
  const fromOpen = (q: Pt): Pt => ({ ...q, t: q.t - tOpen });
  const hist = m.hist.filter((q) => q.t < tOpen).map(fromOpen);
  const since = m.hist.filter((q) => q.t >= tOpen && q.t < 0).map(fromOpen);
  const actual: Pt[] = [{ t: 0, p: p.entry }, ...since, { t: -tOpen, p: mark }];
  const path = livePath(p.id, p.entry);
  const opened = new Date(p.openedAt * 1000);
  return (
    <Chart
      id={`lpc-${p.id}`}
      className="minichart"
      label={path ? "Your drawn path, dashed, against the actual price" : "The actual price since you opened"}
      opts={{
        m: { price: p.entry, dp: m.dp },
        hist,
        tMin: -2,
        tMax: Math.max(6, -tOpen + 0.5, (path?.[path.length - 1]?.t ?? 0) + 0.5),
        path: path ?? undefined,
        faint: true,
        actual,
        c: {
          g: p.dir === "up" ? 1 : -1,
          stop: p.stop,
          entry: p.entry,
          target: p.target,
          liq: p.liq,
          entryMode: "now",
          targets: [],
        },
        levels: true,
        mode: "pos",
        small: true,
        room: 0.02,
        base: opened.getHours() * 60 + opened.getMinutes(),
        nowLabel: "Open",
      }}
    />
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
    <span className={`chipi cov ${cls} as-start`} tabIndex={0} data-tip={tip}>
      <Icon n={c.state === "none" ? "x" : "check"} /> {text}
    </span>
  );
}

function LiveReceiptView({ r }: { r: LiveReceipt }) {
  const dp = MARKETS[r.sym]?.dp ?? 2;
  return (
    <div className="panel rview">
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
        className="btn sm auto as-start"
        onClick={async () => {
          const prices = await receiptPrices(r);
          const drawn = livePath(r.positionId, r.entry);
          shareCard({
            title: `${r.dir === "up" ? "Long" : "Short"} ${r.sym}`,
            result: `${sgn(r.net)} · ${r.collUsd ? `${r.net >= 0 ? "+" : "−"}${Math.abs((r.net / r.collUsd) * 100).toFixed(1)}%` : ""}`,
            good: r.net >= 0,
            sub: `Live on Jupiter Perps · $${px(r.entry, 2)} → $${px(r.exit, 2)}`,
            who: "easy.perp trader",
            path: drawn?.length ? drawn : [{ t: 0, p: r.entry }],
            actual: prices?.actual ?? [
              { t: 0, p: r.entry },
              { t: Math.max(0.25, (r.closedAt - r.openedAt) / 3600), p: r.exit },
            ],
            hist: prices?.hist,
          });
        }}
      >
        <Icon n="arrow" /> Share
      </button>
      {r.txSig && (
        <a className="link fs-s" href={`https://solscan.io/tx/${r.txSig}`} target="_blank" rel="noreferrer">
          View close transaction on Solscan
        </a>
      )}
    </div>
  );
}
