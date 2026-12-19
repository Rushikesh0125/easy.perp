/* Predict pieces: money and time formats, the stake picker, the sign-in gate, the balance and your results. */
import { money, USD } from "@easyperp/core";
import { AUTH_MODE } from "../../auth/store";
import { crowdWritable } from "../../lib/crowd";
import { type HistoryRow, predict, usePredict } from "../../lib/predict";
import { account, useApp } from "../../store";

export const STAKES = [1, 5, 10, 25];
export const usd = (micro: number) => money(micro / USD);
export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export const lenLabel = (len: number) => (len >= 60 ? `${len / 60}h` : `${len}m`);
export function left(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** Children when you can join; otherwise a sign-in button (or why the demo sign-in can't). */
export function JoinGate({ children }: { children: React.ReactNode }) {
  const user = useApp((s) => s.user);
  if (crowdWritable()) return <>{children}</>;
  if (user && AUTH_MODE === "sim") return <p className="muted fs-s m0">Joining needs Google sign-in.</p>;
  return (
    <button type="button" className="btn pri pd-cta" onClick={account.signIn}>
      Sign in to play
    </button>
  );
}

export function StakePicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="pd-stakes" role="group" aria-label="Amount">
      {STAKES.map((s) => (
        <button type="button" key={s} className={s === value ? "on" : ""} aria-pressed={s === value} onClick={() => onChange(s)}>
          ${s}
        </button>
      ))}
    </div>
  );
}

export function TopUp({ now }: { now: number }) {
  const me = usePredict((s) => s.data?.me);
  if (!me) return null;
  return (
    <div className="pd-bal">
      <span className="pill" tabIndex={0} data-tip="Markets use play money for now. Nothing here is real money.">
        Play
      </span>
      <b className="mono">{usd(me.balance)}</b>
      {me.canTopUp ? (
        <button type="button" className="btn sm" onClick={predict.topUp}>
          Top up
        </button>
      ) : me.topUpAt ? (
        <span className="muted fs-s mono" title="Top up to $100">
          +{left(me.topUpAt - now)}
        </span>
      ) : null}
    </div>
  );
}

function resultOf(h: HistoryRow) {
  if (!h.settled) return { text: "Live", cls: "live" };
  if (h.outcome === "void") return { text: "Refund", cls: "muted" };
  const net = (h.payout ?? 0) - h.amount;
  if (net === 0) return { text: "±0", cls: "muted" };
  return net > 0 ? { text: `+${usd(net)}`, cls: "g" } : { text: `−${usd(-net)}`, cls: "l" };
}

const NONE: HistoryRow[] = [];

/** Your recent markets, as a strip of tiles. */
export function History() {
  const rows = usePredict((s) => s.data?.me?.history ?? NONE);
  if (!rows.length) return null;
  return (
    <section className="pd-hist" aria-label="Your markets">
      <b className="fs-s muted">Yours</b>
      <ul>
        {rows.slice(0, 12).map((h) => {
          const r = resultOf(h);
          return (
            <li key={h.market} className={r.cls}>
              <span className="fs-s">
                {h.sym} {h.len ? lenLabel(h.len) : ""}
              </span>
              <span className="pd-hist-side">{h.rank ? `#${h.rank} of ${h.players}` : "Line"}</span>
              <b className="mono">{r.text}</b>
              <small className="muted mono">{clock(h.endAt)}</small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
