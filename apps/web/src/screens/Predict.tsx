/* Predict: Up/Down markets on SOL, BTC and ETH. Pick a side before a market starts; when it ends, the side that
   called it shares the pot, less the app fee. Play money for now. */
import { money, PREDICT, type PredictLen, px, type Side, USD } from "@easyperp/core";
import { useEffect, useState } from "react";
import { AUTH_MODE } from "../auth/store";
import { Skeleton } from "../components/Bits";
import { Ti } from "../components/Icons";
import { crowdWritable } from "../lib/crowd";
import { type Board, type HistoryRow, loadPredict, loadPrices, type MarketView, predict, usePredict } from "../lib/predict";
import { account, useApp } from "../store";

const LEN_LABEL: Record<PredictLen, string> = { 5: "5 min", 15: "15 min", 60: "1 hour" };
const STAKES = [1, 5, 10, 25];
const usd = (micro: number) => money(micro / USD);
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function left(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}:${String(s % 60).padStart(2, "0")}`;
}
const pays = (x: number | null) => (x == null ? "–" : `×${x.toFixed(2)}`);

/** The pot split between Up and Down. */
function PotBar({ m }: { m: MarketView }) {
  const total = m.up + m.down;
  const upShare = total ? m.up / total : 0.5;
  return (
    <div className="pm-pot" aria-label={`Up ${usd(m.up)}, Down ${usd(m.down)}`}>
      <div className="pm-bar">
        <i className="up" style={{ flexGrow: upShare }} />
        <i className="down" style={{ flexGrow: 1 - upShare }} />
      </div>
      <div className="row jsb fs-s">
        <span>
          <b className="g">Up</b> {usd(m.up)}
        </span>
        <span className="muted">
          {m.players} {m.players === 1 ? "player" : "players"}
        </span>
        <span>
          {usd(m.down)} <b className="l">Down</b>
        </span>
      </div>
    </div>
  );
}

function Running({ b, now, price }: { b: Board; now: number; price: number | undefined }) {
  const m = b.running;
  const start = m.startPrice;
  const ahead: Side | null = start && price ? (price > start ? "up" : price < start ? "down" : null) : null;
  const mine = m.mine;
  return (
    <div className="pm-run">
      <div className="row jsb">
        <span className="state live">
          <i />
          Running · ends in {left(m.endAt - now)}
        </span>
        <span className="muted fs-s">Pot {usd(m.up + m.down)}</span>
      </div>
      <div className="pm-prices">
        <div>
          <small>Start</small>
          <b className="mono">{start ? `$${px(start, 2)}` : "–"}</b>
        </div>
        <div>
          <small>Now</small>
          <b className={`mono ${ahead === "up" ? "g" : ahead === "down" ? "l" : ""}`}>{price ? `$${px(price, 2)}` : "–"}</b>
        </div>
        <div>
          <small>Ahead</small>
          <b className={ahead === "up" ? "g" : ahead === "down" ? "l" : ""}>{ahead ? (ahead === "up" ? "Up" : "Down") : "–"}</b>
        </div>
      </div>
      {mine && (
        <p className="pm-mine fs-s m0">
          You're on <b className={mine.side === "up" ? "g" : "l"}>{mine.side === "up" ? "Up" : "Down"}</b> with {usd(mine.amount)}
          {ahead && (ahead === mine.side ? ", ahead so far." : ", behind so far.")}
        </p>
      )}
    </div>
  );
}

function Open({ b, now, stake, busy }: { b: Board; now: number; stake: number; busy: boolean }) {
  const m = b.open;
  const user = useApp((s) => s.user);
  const canJoin = crowdWritable();
  const mine = m.mine;
  const closed = now >= m.lockAt;
  const side = (s: Side) => {
    const other = mine && mine.side !== s;
    const label = s === "up" ? "Up" : "Down";
    return (
      <button
        type="button"
        className={`btn pm-side ${s}`}
        disabled={busy || closed || !!other}
        data-tip={other ? `You're on ${mine!.side === "up" ? "Up" : "Down"} in this market.` : undefined}
        onClick={() => predict.enter(m.id, s, stake * USD)}
      >
        <b>
          {s === "up" ? "↑" : "↓"} {label}
        </b>
        <small>pays {pays(m.pays[s])}</small>
      </button>
    );
  };
  return (
    <div className="pm-open">
      <div className="row jsb">
        <b className="fs-s">
          Next: {clock(m.startAt)} to {clock(m.endAt)}
        </b>
        <span className="muted fs-s">{closed ? "Starting…" : `closes in ${left(m.lockAt - now)}`}</span>
      </div>
      <PotBar m={m} />
      {canJoin ? (
        <div className="pm-sides">
          {side("up")}
          {side("down")}
        </div>
      ) : user && AUTH_MODE === "sim" ? (
        <p className="muted fs-s m0">Joining needs Google sign-in (the demo sign-in can't join).</p>
      ) : (
        <button type="button" className="btn sm pri" onClick={account.signIn}>
          Sign in to join
        </button>
      )}
      {mine && (
        <p className="pm-mine fs-s m0">
          You're in: <b className={mine.side === "up" ? "g" : "l"}>{mine.side === "up" ? "Up" : "Down"}</b>, {usd(mine.amount)}
          {m.pays[mine.side] ? `, would get back ${usd(mine.amount * m.pays[mine.side]!)} if it ends now.` : "."}
        </p>
      )}
    </div>
  );
}

function Card({ b, now, stake }: { b: Board; now: number; stake: number }) {
  const price = usePredict((s) => s.prices[b.sym]);
  const busy = usePredict((s) => s.busy === b.open.id);
  return (
    <article className="panel pm-card">
      <div className="row jsb">
        <span className="pill">
          {b.sym} · {LEN_LABEL[b.len]}
        </span>
        <span className="mono fs-s">{price ? `$${px(price, 2)}` : ""}</span>
      </div>
      <Running b={b} now={now} price={price} />
      <Open b={b} now={now} stake={stake} busy={busy} />
    </article>
  );
}

function resultOf(h: HistoryRow) {
  if (!h.settled) return { text: "In play", cls: "" };
  if (h.outcome === "flat" || h.outcome === "void")
    return { text: h.outcome === "flat" ? "No move, refunded" : "Refunded", cls: "muted" };
  const net = (h.payout ?? 0) - h.amount;
  return net >= 0 ? { text: `Won +${usd(net)}`, cls: "g" } : { text: `Lost ${usd(-net)}`, cls: "l" };
}

function History({ rows }: { rows: HistoryRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="panel pm-hist">
      <b>Your markets</b>
      <ul>
        {rows.map((h) => {
          const [sym, len] = h.market.split("-");
          const r = resultOf(h);
          return (
            <li key={h.market}>
              <span className="pill">
                {sym} · {LEN_LABEL[Number(len) as PredictLen]}
              </span>
              <span className="muted fs-s">ended {clock(h.endAt)}</span>
              <span className="fs-s">
                <b className={h.side === "up" ? "g" : "l"}>{h.side === "up" ? "Up" : "Down"}</b> {usd(h.amount)}
              </span>
              {h.startPrice && h.endPrice ? (
                <span className="mono fs-s muted">
                  ${px(h.startPrice, 2)} → ${px(h.endPrice, 2)}
                </span>
              ) : (
                <span />
              )}
              <b className={`fs-s ${r.cls}`}>{r.text}</b>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Predict() {
  const { data, offline, skew } = usePredict();
  const [len, setLen] = useState<PredictLen>(5);
  const [stake, setStake] = useState(5);
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    loadPredict();
    loadPrices();
    const a = setInterval(loadPredict, 5_000);
    const p = setInterval(loadPrices, 5_000);
    const t = setInterval(() => setNow(Date.now() + usePredict.getState().skew), 1_000);
    return () => {
      clearInterval(a);
      clearInterval(p);
      clearInterval(t);
    };
  }, []);
  if (offline && !data)
    return (
      <div className="blank">
        <b>Predict needs the server</b>
        <span className="muted">It can't be reached right now. Try again in a moment.</span>
      </div>
    );
  if (!data) return <Skeleton rows={3} size="l" label="Loading markets" />;
  const me = data.me;
  const boards = data.boards.filter((b) => b.len === len);
  return (
    <div className="page predict">
      <div className="page-h">
        <h1>Predict</h1>
        <span className="pill" tabIndex={0} data-tip="Markets use play money for now. Nothing here is real money.">
          Play money
        </span>
        <span className="sp" />
        {me && (
          <>
            <span className="pm-bal">
              <small>Balance</small>
              <b>{usd(me.balance)}</b>
            </span>
            {me.canTopUp ? (
              <button type="button" className="btn sm" onClick={predict.topUp}>
                Top up to $100
              </button>
            ) : me.topUpAt ? (
              <span className="muted fs-s">Top up in {left(me.topUpAt - now)}</span>
            ) : null}
          </>
        )}
      </div>
      <p className="muted m0">
        Will the price be higher or lower when the market ends? Pick a side before it starts. The side that's right shares
        everything in the pot, less a{" "}
        <span
          tabIndex={0}
          data-tip="The fee never takes more than the losing side put in, so when you win you always get at least your money back. If the price doesn't move, or nobody takes the other side, everyone gets their money back."
        >
          {data.feeBps / 100}% fee <Ti />
        </span>
        .
      </p>
      <div className="row jsb pm-tools">
        <div className="seg" role="group" aria-label="Market length">
          {PREDICT.lengths.map((l) => (
            <button type="button" key={l} className={l === len ? "on" : ""} aria-pressed={l === len} onClick={() => setLen(l)}>
              {LEN_LABEL[l]}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Amount per pick">
          {STAKES.map((s) => (
            <button
              type="button"
              key={s}
              className={s === stake ? "on" : ""}
              aria-pressed={s === stake}
              onClick={() => setStake(s)}
            >
              ${s}
            </button>
          ))}
        </div>
      </div>
      <div className="pm-grid">
        {boards.map((b) => (
          <Card key={`${b.sym}-${b.len}`} b={b} now={now} stake={stake} />
        ))}
      </div>
      {me && <History rows={me.history} />}
      <p className="fine m0">
        Start and end prices are the 1-minute prices from public exchanges at the start and end times. Markets settle about two
        minutes after they end.
      </p>
    </div>
  );
}
