/* Crowd: drawn ideas you can take onto your chart, and the leaderboard (live trades from the server, or the demo
   board). Real ideas come first; the simulated crowd fills in and stands in when the API can't be reached. */
import { fmtDur, MARKETS, px } from "@easyperp/core";
import { useEffect } from "react";
import { Chart } from "../components/Chart";
import { Icon, Ti } from "../components/Icons";
import {
  board,
  crowd,
  feed,
  handle,
  type Idea,
  ideaName,
  ideaView,
  isMine,
  MIN_TRADES,
  pct,
  syncCrowd,
  useCrowd,
  weekOf,
  weekRanks,
} from "../lib/crowd";
import { account, actions, useApp } from "../store";

const SIM_TIP =
  "Can't reach the server, so every trader here is simulated. Ideas still follow real prices; your demo rank comes from your own closed demo trades.";
const MIX_TIP =
  "Real ideas from people are listed first. Cards marked Simulated come from the demo crowd, which keeps the feed busy.";

function left(ms: number) {
  const h = Math.max(0, Math.floor(ms / 3_600_000));
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.floor((ms / 60_000) % 60)}m`;
}

export function Crowd() {
  const { view, now, online } = useCrowd();
  // Real ideas (and the live board) while this screen is open.
  useEffect(() => {
    syncCrowd();
    const t = setInterval(syncCrowd, 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="page crowd">
      <div className="page-h">
        <h1>Crowd</h1>
        <span className="chipi" tabIndex={0} data-tip={online ? MIX_TIP : SIM_TIP}>
          {online ? "Real + simulated" : "Simulated crowd"}
          <Ti />
        </span>
        <span className="sp" />
        <div className="seg" role="group" aria-label="Crowd view">
          <button
            type="button"
            className={view === "ideas" ? "on" : ""}
            aria-pressed={view === "ideas"}
            onClick={() => crowd.setView("ideas")}
          >
            Ideas
          </button>
          <button
            type="button"
            className={view === "board" ? "on" : ""}
            aria-pressed={view === "board"}
            onClick={() => crowd.setView("board")}
          >
            Leaderboard
          </button>
        </div>
      </div>
      {view === "ideas" ? <Ideas now={now} /> : <Board now={now} />}
    </div>
  );
}

/* ---------- ideas ---------- */
function Ideas({ now }: { now: number }) {
  useApp((s) => s.mktVer);
  const { ideas, remote, filter, online } = useCrowd();
  const ranks = weekRanks();
  const shown = feed({ ideas, remote }).filter((i) => filter === "all" || i.sym === filter);
  return (
    <>
      <div className="row cr-filter" role="group" aria-label="Market filter">
        {["all", "SOL", "ETH", "BTC"].map((f) => (
          <button
            type="button"
            key={f}
            className={`chip ${filter === f ? "on" : ""}`}
            aria-pressed={filter === f}
            onClick={() => crowd.setFilter(f)}
          >
            {f === "all" ? "All markets" : f}
          </button>
        ))}
        <span className="sp" />
        <button type="button" className="btn sm" onClick={() => actions.setTab("trade")}>
          <Icon n="pen" /> Post your own
        </button>
      </div>
      {shown.length ? (
        <div className="cards">
          {shown.map((i) => (
            <IdeaCard key={i.id} i={i} now={now} rank={i.remote ? undefined : ranks.get(i.who)} simTag={online && !i.remote} />
          ))}
        </div>
      ) : (
        <div className="blank">
          <b>No {filter} ideas right now</b>
          <span className="muted">Draw one on the Trade tab and post it.</span>
        </div>
      )}
      <p className="fine">
        Taking an idea copies the drawing onto your chart, starting now at today's price. You still set your own risk, exit and
        leverage, and nothing trades until you confirm.
      </p>
    </>
  );
}

function IdeaCard({ i, now, rank, simTag }: { i: Idea; now: number; rank?: number; simTag: boolean }) {
  const m = MARKETS[i.sym]!;
  const v = ideaView(i, now);
  const mine = isMine(i);
  const name = ideaName(i);
  const status = v.progress >= 1 ? "hit" : v.progress >= 0.25 ? "on" : v.progress >= -0.15 ? "flat" : "against";
  const statusLbl = {
    hit: "Target reached",
    on: `${Math.round(Math.min(v.progress, 1) * 100)}% to target`,
    flat: "Not moving yet",
    against: "Going against",
  }[status];
  const agoLbl = v.ago < 1 / 60 ? "just now" : `${fmtDur(v.ago)} ago`;
  return (
    <article className={`panel pcard idea ${mine ? "mine" : ""}`}>
      <div className="pc-h">
        <span className="ava" aria-hidden="true">
          {mine ? "★" : name[1]!.toUpperCase()}
        </span>
        <b className="who">{name}</b>
        {rank && rank <= 10 && (
          <span className="chipi rank" tabIndex={0} data-tip="Rank on this week's demo leaderboard.">
            #{rank}
          </span>
        )}
        {simTag && (
          <span className="chipi cr-sim" tabIndex={0} data-tip="From the simulated demo crowd, not a real person.">
            Simulated
          </span>
        )}
        <span className="muted cr-ago">{agoLbl}</span>
        <span className="sp" />
        <span className="pill">
          {i.dir === "up" ? "Long" : "Short"} {i.sym} · {fmtDur(v.h)}
        </span>
      </div>
      <div className="pc-b">
        <Chart
          id={`idea-${i.id}`}
          className="minichart"
          label={`${name}'s drawing, dashed, against the real ${i.sym} price since it was posted`}
          opts={{
            m: { price: m.price, dp: m.dp },
            hist: m.hist,
            tMin: -Math.max(1, v.h * 0.35, v.ago * 1.5 + 0.5),
            tMax: Math.max(v.h - v.ago, v.h * 0.25),
            path: v.path,
            mode: "pos",
            small: true,
            room: 0.015,
            nowLabel: "Now",
          }}
        />
        <div className="cr-stats">
          <div>
            <small>Posted at</small>
            <b>${px(v.p0, m.dp)}</b>
          </div>
          <div>
            <small>Target</small>
            <b>${px(v.target, m.dp)}</b>
          </div>
          <div tabIndex={0} data-tip="Price change since it was posted, in the idea's direction.">
            <small>
              Since posted
              <Ti />
            </small>
            <b className={v.move >= 0 ? "g" : "l"}>{pct(v.move, 2)}</b>
          </div>
          <div>
            <small>Taken by</small>
            <b>{i.tails}</b>
          </div>
        </div>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className={`state cr-${status}`}>
            <i />
            {v.ended ? `Ended · ${statusLbl.toLowerCase()}` : statusLbl}
          </span>
          {mine ? (
            <span className="muted" style={{ fontSize: 13 }}>
              Your idea
            </span>
          ) : (
            <button type="button" className={`btn sm ${i.took ? "" : "pri"}`} onClick={() => crowd.take(i.id)}>
              {i.took ? "Take again" : "Take this trade"} <Icon n="arrow" />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

/* ---------- leaderboard ---------- */
/** One leaderboard line, whichever board it comes from. */
interface Line {
  key: string;
  rank: number | null;
  name: string;
  trades: number;
  wins: number;
  ror: number;
  me: boolean;
}

function Board({ now }: { now: number }) {
  const { scope, source, online, live } = useCrowd();
  const user = useApp((s) => s.user);
  useApp((s) => s.receipts.length);
  const isLive = source === "live" && online;

  let lines: Line[];
  let me: Line | null;
  let loading = false;
  if (isLive) {
    const b = live[scope];
    loading = !b;
    const toLine = (r: NonNullable<typeof b>["rows"][number]): Line => ({
      key: `l-${r.handle}`,
      rank: r.rank,
      name: r.me ? "You" : `@${r.handle}`,
      trades: r.trades,
      wins: r.wins,
      ror: r.ror,
      me: r.me,
    });
    lines = (b?.rows ?? []).map(toLine);
    me = b?.me ? toLine(b.me) : null;
  } else {
    const d = board(scope);
    lines = d.rows.map((r) => ({
      key: `d-${r.who}`,
      rank: r.rank,
      name: handle(r.who),
      trades: r.trades,
      wins: r.wins,
      ror: r.ror,
      me: r.who < 0,
    }));
    me = d.me ? { key: "d-me", rank: lines.find((l) => l.me)?.rank ?? null, name: "You", ...d.me, me: true } : null;
  }
  const top = lines.slice(0, 15);
  const mineRow = lines.find((l) => l.me);

  return (
    <>
      <div className="row cr-filter">
        <div className="seg" role="group" aria-label="Leaderboard source">
          <button
            type="button"
            className={isLive ? "on" : ""}
            aria-pressed={isLive}
            disabled={!online}
            onClick={() => crowd.setSource("live")}
            data-tip={online ? "Real trades on Jupiter Perps, from closed receipts." : "Can't reach the server right now."}
          >
            Live
          </button>
          <button
            type="button"
            className={!isLive ? "on" : ""}
            aria-pressed={!isLive}
            onClick={() => crowd.setSource("demo")}
            data-tip="Demo trades: the simulated crowd and your own demo trades this session."
          >
            Demo
          </button>
        </div>
        <div className="seg" role="group" aria-label="Leaderboard period">
          {(["week", "all"] as const).map((k) => (
            <button
              type="button"
              key={k}
              className={scope === k ? "on" : ""}
              aria-pressed={scope === k}
              onClick={() => crowd.setScope(k)}
            >
              {k === "week" ? "This week" : "All time"}
            </button>
          ))}
        </div>
        {scope === "week" && <span className="chipi">Resets in {left(weekOf(now).ends - now)}</span>}
        <span className="sp" />
        <span
          className="chipi"
          tabIndex={0}
          data-tip={`Ranked by return on risk: total net result ÷ total collateral committed, so a $10 trader can beat a $1,000 one. At least ${MIN_TRADES} closed trades to rank.`}
        >
          Return on risk
          <Ti />
        </span>
      </div>

      <MyStanding me={me} total={lines.length} signedIn={!!user} live={isLive} />

      {loading ? (
        <p className="muted">Loading the live board…</p>
      ) : lines.length ? (
        <div className="cr-board" aria-label="Leaderboard">
          <div className="cr-tr cr-th" aria-hidden="true">
            <span>#</span>
            <span>Trader</span>
            <span>Trades</span>
            <span>Win rate</span>
            <span>Return on risk</span>
          </div>
          {top.map((l) => (
            <BoardLine key={l.key} l={l} />
          ))}
          {mineRow && (mineRow.rank ?? 0) > top.length && (
            <>
              <div className="cr-gap" aria-hidden="true">
                ⋯
              </div>
              <BoardLine l={mineRow} />
            </>
          )}
        </div>
      ) : (
        <div className="blank">
          <b>Nobody is ranked on the live board {scope === "week" ? "this week" : "yet"}</b>
          <span className="muted">Close {MIN_TRADES} live trades to be first. The Demo board shows how it works meanwhile.</span>
        </div>
      )}
    </>
  );
}

function BoardLine({ l }: { l: Line }) {
  const rank = l.rank ?? 0;
  return (
    <div className={`cr-tr ${l.me ? "me" : ""} ${rank && rank <= 3 ? `cr-top cr-top${rank}` : ""}`}>
      <span className="cr-rank">{l.rank ?? "–"}</span>
      <span className="cr-name">
        <span className="ava" aria-hidden="true">
          {l.me ? "★" : (l.name[1] ?? "?").toUpperCase()}
        </span>
        {l.name}
      </span>
      <span className="mono">{l.trades}</span>
      <span className="mono">{l.trades ? Math.round((l.wins / l.trades) * 100) : 0}%</span>
      <span className={`mono cr-ror ${l.ror >= 0 ? "g" : "l"}`}>{pct(l.ror)}</span>
    </div>
  );
}

function MyStanding({ me, total, signedIn, live }: { me: Line | null; total: number; signedIn: boolean; live: boolean }) {
  const kind = live ? "live" : "demo";
  if (!signedIn)
    return (
      <div className="panel cr-me">
        <div>
          <b>Get on the board</b>
          <span className="muted">
            Sign in and close {MIN_TRADES} {kind} trades to be ranked.
          </span>
        </div>
        <button type="button" className="btn sm pri" onClick={account.signIn}>
          Sign in
        </button>
      </div>
    );
  if (!me || me.trades < MIN_TRADES)
    return (
      <div className="panel cr-me">
        <div>
          <b>
            {me?.trades ?? 0} of {MIN_TRADES} {kind} trades to get ranked
          </b>
          <span className="muted">Close {MIN_TRADES - (me?.trades ?? 0)} more to join this board.</span>
        </div>
        <div className="cr-prog" aria-hidden="true">
          {[...Array(MIN_TRADES).keys()].map((k) => (
            <i key={k} className={k < (me?.trades ?? 0) ? "on" : ""} />
          ))}
        </div>
        <button type="button" className="btn sm" onClick={() => actions.setTab("trade")}>
          <Icon n="pen" /> Draw a trade
        </button>
      </div>
    );
  return (
    <div className="panel cr-me ranked">
      <div>
        <small className="muted">Your rank</small>
        <b className="cr-big">
          {me.rank ? `#${me.rank}` : "–"} <span className="muted">of {total}</span>
        </b>
      </div>
      <div>
        <small className="muted">Return on risk</small>
        <b className={`cr-big ${me.ror >= 0 ? "g" : "l"}`}>{pct(me.ror)}</b>
      </div>
      <div>
        <small className="muted">Wins</small>
        <b className="cr-big">
          {me.wins}/{me.trades}
        </b>
      </div>
    </div>
  );
}
