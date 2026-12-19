import { fmtDur, MARKET_LIST, MARKETS, money, px, sgn } from "@easyperp/core";
import { useEffect, useRef, useState } from "react";
import { AUTH_MODE, useAuth } from "./auth/store";
import { Metrics } from "./components/Bits";
import { Chart } from "./components/Chart";
import { Icon, Ti } from "./components/Icons";
import { ReadRecord } from "./components/Ladder";
import { crowd } from "./lib/crowd";
import { loadVault, useVault, vaultTerms } from "./lib/live";
import { useNetwork } from "./lib/network";
import { shareCard } from "./lib/share";
import { account, actions, ORDER_STEPS, retryOrder, runOrder, spanFor, useApp, VENUE } from "./store";

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Overlays() {
  const s = useApp();
  return (
    <div id="ov">
      {s.menu === "mkt" && <MarketMenu />}
      {s.quick && <QuickPick />}
      {s.order && <OrderModal />}
      {s.receiptId != null && <ReceiptModal />}
      {s.onb != null && <Onboarding />}
      {s.toast && (
        <div className="toast" role="status" aria-live="polite">
          {s.toast.text}
          {s.toast.receiptId != null && (
            <button
              type="button"
              className="link toast-act"
              onClick={() => actions.set({ receiptId: s.toast!.receiptId!, toast: null })}
            >
              Receipt
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function Modal({
  title,
  id,
  onClose,
  children,
  head,
  className,
}: {
  title: string;
  id: string;
  onClose?: () => void;
  children: React.ReactNode;
  head?: React.ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Focus moves into the dialog on open, Tab stays inside, Escape closes, and focus returns on close.
  useEffect(() => {
    const box = ref.current!;
    const prev = document.activeElement as HTMLElement | null;
    box.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (closeRef.current) {
          e.stopPropagation();
          closeRef.current();
        }
        return;
      }
      if (e.key !== "Tab") return;
      const els = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!els.length) return e.preventDefault();
      const first = els[0]!,
        last = els[els.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (prev?.isConnected) prev.focus();
    };
  }, []);
  // When the focused control disappears (an order step changes), keep focus in the dialog.
  useEffect(() => {
    const box = ref.current;
    if (box && !box.contains(document.activeElement)) box.focus();
  });
  return (
    <div className="scrim">
      <div
        className={`modal${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        ref={ref}
        tabIndex={-1}
      >
        <div className="modal-h">
          {head}
          <h2 id={id} style={head ? { marginLeft: 6 } : undefined}>
            {title}
          </h2>
          {onClose && (
            <button type="button" className="ibtn x" onClick={onClose} aria-label="Close">
              <Icon n="x" />
            </button>
          )}
        </div>
        <div className="modal-b">{children}</div>
      </div>
    </div>
  );
}

function MarketMenu() {
  const cur = useApp((s) => s.mkt);
  const [pos, setPos] = useState({ left: 0, top: 60 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = document.querySelector<HTMLElement>(".mkt"),
      app = document.querySelector(".app") as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    // Focus goes back to the market button when the menu closes.
    const back = () => {
      if (b?.isConnected) b.focus();
    };
    if (!b || !app) return back;
    const r = b.getBoundingClientRect(),
      ar = app.getBoundingClientRect(),
      sc = ar.width / app.offsetWidth || 1;
    setPos({ left: (r.left - ar.left) / sc, top: (r.bottom - ar.top) / sc + 6 });
    return back;
  }, []);
  const close = () => actions.set({ menu: null });
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...ref.current!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close();
    }
  };
  return (
    <>
      <div className="scrim clear" onClick={close} aria-hidden="true" />
      <div className="menu" role="menu" aria-label="Markets" style={pos} ref={ref} onKeyDown={onKey}>
        {MARKET_LIST.map((m) => (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={m.sym === cur}
            tabIndex={m.sym === cur ? 0 : -1}
            key={m.sym}
            className={m.sym === cur ? "on" : ""}
            onClick={() => actions.setMarket(m.sym)}
          >
            {m.sym} · {m.name}
            <span>${px(m.price, m.dp)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function QuickPick() {
  const s = useApp();
  const close = () => actions.set({ quick: false });
  return (
    <Modal title="Quick pick" id="qh" onClose={close}>
      <div className="ud-dir" role="group" aria-label="Direction">
        {(["up", "down"] as const).map((d) => (
          <button type="button" key={d} className={s.dir === d ? "on" : ""} onClick={() => actions.set({ dir: d })}>
            {d === "up" ? "▲ Up" : "▼ Down"}
          </button>
        ))}
      </div>
      <div className="rng">
        <span className="lbl">Over the next</span>
        <div className="hz">
          {(
            [
              [0.25, "15 min"],
              [1, "1 hour"],
              [4, "4 hours"],
              [24, "1 day"],
            ] as const
          ).map(([v, n]) => (
            <button
              type="button"
              key={v}
              className={s.horizon === v ? "on" : ""}
              onClick={() => actions.set({ horizon: v, span: spanFor(v) })}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      <button type="button" className="btn pri" onClick={() => actions.set({ input: "updown", quick: false })}>
        Use quick pick
      </button>
      <button type="button" className="link as-center" onClick={() => actions.set({ input: "draw", quick: false, tool: "draw" })}>
        <Icon n="pen" size={16} /> Draw instead for a more precise trade
      </button>
    </Modal>
  );
}

function OrderModal() {
  const o = useApp((s) => s.order)!;
  const c = o.c,
    m = MARKETS[o.sym]!;
  const usd = (v: number) => `$${px(v, m.dp)}`;
  const close = () => actions.set({ order: null });
  const remind = useApp((s) => s.remind);
  const reads = useApp((s) => s.reads);
  const days = useApp((s) => s.days);
  const openN = useApp((s) => (s.venueMode === "live" ? s.liveOpen : s.positions.filter((q) => q.state === "open").length));
  const vault = useVault((s) => s.info);
  useEffect(() => {
    if (o.live) loadVault();
  }, [o.live]);
  // The funding vault covers Jupiter's borrow fee; it doesn't apply to Phoenix trades.
  const terms = o.live && VENUE.id === "jupiter" ? vaultTerms(vault, c.E) : null;
  const liveDip = !!o.live && c.entryMode === "dip";
  const until = (sec: number) =>
    new Date(sec * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const steps = (
    <ol className="steps" aria-live="polite">
      {ORDER_STEPS.map((n, i) => {
        let cls = "todo",
          note = "";
        if (o.status === "failed" && i === o.failAt) {
          cls = "fail";
          note = "Failed";
        } else if (i < o.step || o.status === "done") cls = "done";
        else if (i === o.step && o.status === "running") cls = "now";
        if (i === 0)
          note =
            note ||
            (o.live
              ? `${money(c.coll)}${terms ? ` + ${money(terms.fee, 2)} fee` : ""} USDC from your wallet`
              : `${money(c.coll)} to margin`);
        if (o.live && i === o.step && cls === "now" && o.note) note = o.note;
        if (i === 2 && c.entryMode === "dip" && cls === "now") note = `Waiting for ${usd(c.entry)}`;
        if (i === 2 && c.entryMode === "now" && cls === "now" && !o.note) note = "Opening your position";
        return (
          <li key={n} className={cls}>
            <span className="dot">{cls === "done" ? "✓" : cls === "fail" ? "!" : i + 1}</span>
            {n}
            <small>{note}</small>
          </li>
        );
      })}
      {o.status === "failed" && !o.live && (
        <li className="fail">
          <span className="dot">↩</span>Refunded<small>{money(c.coll)} back</small>
        </li>
      )}
      {o.live && o.status === "done" && (
        <li className={o.protect === "ok" ? "done" : o.protect === "failed" ? "fail" : "now"}>
          <span className="dot">{o.protect === "ok" ? "✓" : o.protect === "failed" ? "!" : "5"}</span>
          Exit and target on chain
          <small>
            {o.protect === "ok" ? "Set" : o.protect === "failed" ? "Set it from Positions" : "Approve in your wallet"}
          </small>
        </li>
      )}
    </ol>
  );
  const title =
    o.status === "confirm"
      ? "Confirm trade"
      : o.status === "done"
        ? o.armed
          ? "Waiting for the dip"
          : "Order filled"
        : o.status === "failed"
          ? "Order failed"
          : "Opening trade";
  return (
    <Modal title={title} id="oh" onClose={o.status === "running" && !o.slow ? undefined : close}>
      {o.status === "confirm" && (
        <>
          <Metrics
            big
            commit={money(c.coll, 0)}
            gain={sgn(c.net, 0)}
            loss={`−${money(c.loss, 0)}`}
            labels={["Commit", "At target", "At exit"]}
          />
          <div className="kv">
            <span>Direction</span>
            <span>
              {c.g > 0 ? "Long" : "Short"} {o.sym}
            </span>
            <span>Entry</span>
            <span>
              {c.entryMode === "dip"
                ? `At ${usd(o.liveLevels?.entry ?? c.entry)} (we wait)`
                : `Market ~${usd(o.liveLevels?.price ?? c.entry)}`}
            </span>
            {o.live && o.liveLevels ? (
              <>
                <span>Live price</span>
                <span>{usd(o.liveLevels.price)}</span>
                <span>Planned exit</span>
                <span>{usd(o.liveLevels.stop)}</span>
                <span>{c.targets.length > 1 ? "Targets" : "Target"}</span>
                <span>{c.targets.map((t) => usd(t.p * o.liveLevels!.k)).join(" · ")}</span>
              </>
            ) : (
              <>
                <span>Planned exit</span>
                <span>{usd(c.stop)}</span>
                <span>{c.targets.length > 1 ? "Targets" : "Target"}</span>
                <span>
                  {c.targets.map((t) => usd(t.p)).join(" · ")}
                  {c.targets.length > 1 && ` (${Math.round(c.targets[0]!.share * 100)}% each)`}
                </span>
              </>
            )}
            <span>Exposure</span>
            <span>
              {money(c.E, 0)} · {c.lev}×
            </span>
            <span>Est. costs to hold {fmtDur(c.tEnd)}</span>
            <span>{money(c.fees + Math.max(0, c.carry))}</span>
            {terms && (
              <>
                <span>
                  easy.perp fee{" "}
                  <span
                    tabIndex={0}
                    data-tip={`${(terms.feeBps / 100).toFixed(2)}% of your exposure, paid once when the trade opens. It funds the borrow cover below. If the trade doesn't fill, it comes back to you.`}
                  >
                    <Ti />
                  </span>
                </span>
                <span>{money(terms.fee, 2)}</span>
                <span>
                  Borrow fee, first {terms.hours}h{" "}
                  <span
                    tabIndex={0}
                    data-tip={`Jupiter's borrow fee for your first ${terms.hours} hours is paid back to your wallet in USDC${terms.capYearly != null ? `, up to ${Math.round(terms.capYearly * 100)}% a year (about ${money(terms.capDay ?? 0, 2)} for this trade)` : ""}. It arrives after ${terms.hours} hours, or when you close.`}
                  >
                    <Ti />
                  </span>
                </span>
                <span className="g">Paid back</span>
              </>
            )}
            <span>Venue</span>
            <span>
              {VENUE.label} {o.live ? (useNetwork.getState().test ? "(test network)" : "(live, mainnet)") : "(simulated)"}
            </span>
          </div>
          <p className="fine tl m0">
            {liveDip
              ? `Real funds. You sign the entry and its exit and target now; we send the entry when ${o.sym} reaches ${usd(o.liveLevels?.entry ?? c.entry)}, until your line ends, even with the app closed. Cancel any time in Positions. The first dip order also needs a one-time wallet setup (about 0.003 SOL, which stays yours).`
              : o.live
                ? "Real funds. Your drawing is kept in percent and placed at the live price. You'll approve two wallet requests: the trade, then its exit and target."
                : `Planned exits may fill at a different price. The ${VENUE.carryLabel.toLowerCase()} fee can change.`}
          </p>
          <label className="toggle remind">
            <input type="checkbox" checked={remind} onChange={(e) => actions.setRemind(e.target.checked)} />
            <span className="sw2" aria-hidden="true" />
            <span>Tell me when it closes, so I can see if my read was right</span>
          </label>
          <button type="button" className="btn pri" onClick={runOrder}>
            {liveDip
              ? `Sign and wait for ${usd(o.liveLevels?.entry ?? c.entry)} · ${money(c.coll, 0)} USDC`
              : o.live
                ? `Confirm live trade · ${money(c.coll, 0)} USDC${terms ? ` + ${money(terms.fee, 2)} fee` : ""}`
                : "Confirm demo trade"}
          </button>
        </>
      )}
      {o.status === "running" && !o.slow && (
        <>
          {steps}
          <button type="button" className="btn pri" disabled>
            Working… please wait
          </button>
        </>
      )}
      {o.status === "running" && o.slow && (
        <>
          {steps}
          <p className="m0 fw6" role="status">
            This is taking longer than usual. The market is busy.
          </p>
          <p className="muted m0">
            Your money is safe: the trade either opens or the {money(c.coll)} goes back to your wallet on its own. You can close
            this window; Positions keeps following it.
          </p>
          <div className="row">
            <button type="button" className="btn pri f1" onClick={() => actions.set({ order: null, tab: "positions" })}>
              Follow it in Positions
            </button>
          </div>
        </>
      )}
      {o.status === "failed" && (
        <>
          {steps}
          <p className="m0 fw6" role="alert">
            {o.live
              ? (o.error ?? "The order didn't go through.")
              : `The price moved before your order could fill, so it didn't open. Your ${money(c.coll)} is back in your trading balance.`}
          </p>
          <div className="row">
            <button type="button" className="btn pri f1" onClick={retryOrder}>
              Retry
            </button>
            <button type="button" className="btn" onClick={close}>
              Edit trade
            </button>
          </div>
        </>
      )}
      {o.status === "done" && o.armed && (
        <>
          <p className="m0 fw6" role="status">
            {VENUE.id === "phoenix"
              ? `On Phoenix's book: it enters ${c.g > 0 ? "long" : "short"} ${o.sym} at ${usd(o.armed.trigger)} if the price gets there.`
              : `Signed. We'll enter ${c.g > 0 ? "long" : "short"} ${o.sym} at ${usd(o.armed.trigger)} when the price gets there.`}
          </p>
          <p className="muted m0">
            {VENUE.id === "phoenix"
              ? "It waits on Phoenix's book until it fills or you cancel it in Positions, even with the app closed. Its exit and target are attached and start when it fills. Its collateral stays in your Phoenix account meanwhile."
              : `It waits until ${until(o.armed.expiresAt)}, even with the app closed. Its exit and target go on chain right after it fills. Nothing is taken from your wallet until then, and you can cancel it in Positions.`}
          </p>
          <div className="row">
            <button type="button" className="btn pri f1" onClick={() => actions.set({ order: null, tab: "positions" })}>
              See it in Positions
            </button>
            <button type="button" className="btn" onClick={close}>
              Draw another
            </button>
          </div>
        </>
      )}
      {o.status === "done" && !o.armed && (
        <>
          {steps}
          <p className="m0 fw6">
            {c.g > 0 ? "Long" : "Short"} {o.sym} is open{o.live ? ` on ${VENUE.label}` : ` at ${usd(o.fillPrice ?? c.entry)}`}.
          </p>
          <ReadRecord reads={reads} days={days} sym={o.sym} open={Math.max(0, openN - 1)} />
          <button
            type="button"
            className="btn sm"
            onClick={() => crowd.postTrade(c, o.sym)}
            data-tip="Share this drawing in Crowd so others can take it. Only the shape is shared, not your size."
          >
            <Icon n="crowd" /> Share the drawing in Crowd
          </button>
          <div className="row">
            <button type="button" className="btn pri f1" onClick={() => actions.set({ order: null, tab: "positions" })}>
              View position
            </button>
            <button type="button" className="btn" onClick={close}>
              Draw another
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function ReceiptModal() {
  const id = useApp((s) => s.receiptId);
  const r = useApp((s) => s.receipts.find((x) => x.id === id));
  if (!r) return null;
  const m = MARKETS[r.sym]!;
  const usd = (v: number) => `$${px(v, m.dp)}`;
  // Frame the chart on the trade itself: from a little before the open to a little after the later of the drawn
  // line's end and the close, so a short trade isn't squeezed into the corner of a fixed 6h window.
  const tEnd = Math.max(r.path[r.path.length - 1]?.t ?? 0, r.actual[r.actual.length - 1]?.t ?? 0);
  const win = Math.max(0.25, tEnd * 1.3);
  return (
    <Modal
      title={`Receipt · ${r.dir === "up" ? "Long" : "Short"} ${r.sym}`}
      id="rh"
      onClose={() => actions.set({ receiptId: null })}
    >
      <span className="state closed">
        <i />
        Position closed · {r.reasonLbl}
      </span>
      <Chart
        id="rc-chart"
        className="minichart rc-chart"
        label="Your drawn path against what the price did"
        opts={{
          m: { price: r.entry, dp: m.dp },
          hist: r.hist,
          tMin: -win * 0.6,
          tMax: win,
          path: r.path,
          faint: true,
          actual: r.actual,
          levels: false,
          small: true,
          room: 0.02,
          base: r.base,
          nowLabel: "Open",
          mode: "pos",
        }}
      />
      <div className="kv">
        <span>Entry → exit</span>
        <span>
          {usd(r.entry)} → {usd(r.exit)}
        </span>
        <span>Exposure</span>
        <span>{money(r.E, 0)}</span>
      </div>
      <div className="recon">
        <div>
          <span>Price movement result</span>
          <b className={r.priceResult >= 0 ? "g" : "l"}>{sgn(r.priceResult)}</b>
        </div>
        <div>
          <span>
            Trading fees{" "}
            <span className="muted mono fs-2xs">
              open {money(r.feeOpen)} + close {money(r.feeClose)}
            </span>
          </span>
          <b className="l">−{money(r.fees)}</b>
        </div>
        <div>
          <span>{VENUE.carryLabel} fee</span>
          <b className={r.carry > 0 ? "l" : "g"}>
            {r.carry > 0.005 ? "−" : r.carry < -0.005 ? "+" : ""}
            {money(Math.abs(r.carry))}
          </b>
        </div>
        <div className="net">
          <span>Net result</span>
          <b className={r.net >= 0 ? "g" : "l"}>{sgn(r.net)}</b>
        </div>
      </div>
      <div className="kv">
        <span>Collateral returned</span>
        <span>{money(r.coll)}</span>
        <span>Plus net result</span>
        <span>{sgn(r.net)}</span>
        <span className="tot">To trading balance</span>
        <span className="tot">{money(r.returned)} USDC</span>
      </div>
      <button
        type="button"
        className="btn"
        onClick={() =>
          shareCard({
            title: `${r.dir === "up" ? "Long" : "Short"} ${r.sym}`,
            result: `${sgn(r.net)} · ${r.coll ? `${r.net >= 0 ? "+" : "−"}${Math.abs((r.net / r.coll) * 100).toFixed(1)}%` : ""}`,
            good: r.net >= 0,
            sub: `${r.reasonLbl} · $${px(r.entry, m.dp)} → $${px(r.exit, m.dp)} · demo trade`,
            who: "easy.perp trader",
            path: r.path,
            actual: r.actual,
            hist: r.hist.filter((q) => q.t >= -3),
          })
        }
      >
        <Icon n="arrow" /> Share this trade
      </button>
    </Modal>
  );
}

function Onboarding() {
  const s = useApp();
  const auth = useAuth();
  const st = s.onb!;
  const dots = (
    <div className="onb-dots" aria-label={`Step ${st + 1} of 5`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <i key={i} className={i <= st ? "on" : ""} />
      ))}
    </div>
  );
  const next = () => actions.set({ onb: st + 1 });
  const steps: [string, React.ReactNode][] = [
    [
      "Sign in",
      <>
        <div className="onb-art">
          <Icon n="pen" size={56} />
        </div>
        <p className="m0">Draw your trade on the chart. Get a perp position you can understand.</p>
        <button
          type="button"
          className="btn pri"
          onClick={account.google}
          disabled={auth.phase === "oauth" || auth.phase === "loading"}
        >
          {auth.phase === "oauth" ? "Opening Google…" : "Continue with Google"}
        </button>
        {auth.phase === "error" && (
          <p className="fine c-loss" role="alert">
            {auth.error}
          </p>
        )}
        <p className="fine">
          {AUTH_MODE === "privy"
            ? "Google signs you in. We never see your password. A Solana wallet is created for you and only you can sign with it."
            : "Simulated sign-in. This build doesn't contact Google or ask for a password."}
        </p>
      </>,
    ],
    [
      "Your wallet is ready",
      <>
        <div className="onb-art stack">
          <span className="lbl">Solana wallet</span>
          {AUTH_MODE === "privy" && !auth.wallet ? (
            <span className="addr">{auth.phase === "error" ? "Wallet setup failed" : "Creating your wallet…"}</span>
          ) : (
            <span className="addr">{AUTH_MODE === "privy" ? auth.wallet : s.wallet.addr}</span>
          )}
        </div>
        <div className="row">
          <span className="chipi">
            <Icon n="check" size={14} /> You own it
          </span>
          <span
            className="chipi"
            tabIndex={0}
            data-tip="Sign in with the same Google account to recover it. Export the key from Account."
          >
            Recover with Google
            <Ti />
          </span>
        </div>
        <button type="button" className="btn pri" onClick={next} disabled={AUTH_MODE === "privy" && !auth.wallet}>
          Next
        </button>
      </>,
    ],
    [
      "Add demo funds",
      <>
        <div className="flow">
          <span>Demo USDC</span>
          <i />
          <span>Wallet</span>
          <i />
          <span>Trading balance</span>
        </div>
        <div className="choice three">
          {[250, 500, 1000].map((v) => (
            <button type="button" key={v} className={s.onbFund === v ? "on" : ""} onClick={() => actions.set({ onbFund: v })}>
              ${v}
            </button>
          ))}
        </div>
        <button type="button" className="btn pri" onClick={account.addFunds}>
          Add {money(s.onbFund, 0)} demo USDC
        </button>
        <p className="fine">Lands in your wallet, then moves to your trading balance. Withdraw any time in Account.</p>
      </>,
    ],
    [
      "Choose a trade amount",
      <>
        <p className="m0">What each trade puts in. The exit you set on the chart decides what it can lose.</p>
        <div className="choice">
          {[25, 50, 100, 250].map((v) => (
            <button type="button" key={v} className={s.size === v ? "on" : ""} onClick={() => actions.set({ size: v })}>
              ${v}
            </button>
          ))}
        </div>
        <button type="button" className="btn pri" onClick={next}>
          Continue
        </button>
      </>,
    ],
    [
      "Make your first trade",
      <>
        <div className="onb-art">
          <svg viewBox="0 0 200 100" width="200" height="100" aria-hidden="true">
            <path d="M10 70 L60 60 L90 72" fill="none" stroke="currentColor" strokeWidth="2" />
            <line x1="90" x2="90" y1="10" y2="95" stroke="currentColor" strokeWidth="1.5" />
            <path className="c-ghost dim" d="M90 72 C110 90 130 80 150 50 S180 25 190 20" />
          </svg>
        </div>
        <p className="m0">
          Drag from <b>Now</b> into the shaded area. The trade preview fills in as you draw.
        </p>
        <button type="button" className="btn pri" onClick={account.finishOnboarding}>
          <Icon n="pen" /> Start drawing
        </button>
      </>,
    ],
  ];
  const [t, b] = steps[st]!;
  return (
    <Modal title={t} id="onh" head={dots} onClose={() => actions.set({ onb: null, pendingTrade: false })}>
      {b}
    </Modal>
  );
}
