/* Earn: stake USDC in the funding vault. The vault earns most of easy.perp's trading fee and uses it to pay back
   traders' borrow fees for their first 24 hours. Live on Solana when signed in for live trading; simulated in demo. */
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "../components/Bits";
import { Icon, Ti } from "../components/Icons";
import {
  COOLDOWN_DAYS,
  demoAct,
  demoMine,
  demoSkipCooldown,
  demoStats,
  type EarnAction,
  fetchMine,
  fetchStats,
  fmt,
  liveAct,
  type MyStake,
  timeLeft,
  useDemoEarn,
  type VaultStats,
} from "../lib/earn";
import { account, useApp } from "../store";

const pct = (v: number, dp = 1) => `${(v * 100).toFixed(dp)}%`;
const compact = (v: number) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${(v / 1e3).toFixed(1)}k` : fmt(v, v >= 100 ? 0 : 2);

/** Vault data for the current mode, refreshed every 15s live and every second in demo (so the stake visibly grows). */
function useEarn() {
  const live = useApp((s) => s.venueMode === "live" && !!s.user);
  const signedIn = useApp((s) => !!s.user);
  useDemoEarn(); // re-render on demo changes
  const trading = useApp((s) => s.trading);
  const [stats, setStats] = useState<VaultStats | null>(null);
  const [mine, setMine] = useState<MyStake | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const load = useCallback(async () => {
    if (!live) {
      const now = Date.now() / 1000;
      setStats(demoStats(now));
      setMine(signedIn ? demoMine(now) : null);
      return;
    }
    try {
      const s = await fetchStats();
      setStats(s);
      if (s.enabled) setMine(await fetchMine());
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [live, signedIn]);
  useEffect(() => {
    load();
    const t = setInterval(() => setTick((x) => x + 1), live ? 15_000 : 1000);
    return () => clearInterval(t);
  }, [load, live]);
  useEffect(() => {
    if (tick) load();
  }, [tick, load]);
  // demo: reflect deposits and balance changes immediately
  useEffect(() => {
    if (!live) load();
  }, [trading, live, load]);
  const act = async (a: EarnAction, amount?: number) => {
    if (live) {
      const ok = await liveAct(a, amount);
      if (ok) await load();
      return ok;
    }
    demoAct(a, amount);
    await load();
    return true;
  };
  return { live, signedIn, stats, mine, err, act, load };
}

export function Earn() {
  const { live, signedIn, stats, mine, err, act, load } = useEarn();
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState("");
  const [open, setOpen] = useState<"deposit" | "withdraw" | null>(null);
  const run = async (a: EarnAction, amt?: number) => {
    setBusy(true);
    const ok = await act(a, amt);
    setBusy(false);
    if (ok) {
      setOpen(null);
      setAmount("");
    }
  };

  if (live && stats && !stats.enabled)
    return (
      <div className="page earn">
        <Header live={live} />
        <div className="blank">
          <b>The vault opens soon</b>
          <span className="muted">Staking goes live once the vault is deployed and audited. Switch to demo to try it.</span>
        </div>
      </div>
    );
  if (!stats)
    return (
      <div className="page earn">
        <Header live={live} />
        {err ? (
          <div className="blank" role="alert">
            <b>Couldn't load the vault</b>
            <span className="muted">{err.replace(/\.$/, "")}. Check your connection and try again.</span>
            <button type="button" className="btn auto" onClick={load}>
              Try again
            </button>
          </div>
        ) : (
          <Skeleton rows={3} size="m" label="Loading the vault" />
        )}
      </div>
    );

  const now = Date.now() / 1000;
  const fill = stats.maxTotalAssets ? Math.min(1, (stats.totalAssets ?? 0) / stats.maxTotalAssets) : 0;
  const w = mine?.withdrawal ?? null;
  const ready = !!w && now >= w.unlockTs;
  const amt = Number(amount);
  const max = mine?.walletUsdc ?? 0;
  const status = stats.paused
    ? {
        t: "Paused",
        tip: "Deposits, new cover and payouts are paused for safety (72 hours at most). Withdrawals keep working.",
        cls: "warn",
      }
    : stats.breaker
      ? {
          t: "New cover paused",
          tip: "The vault lost more than its loss limit, so it stopped covering new trades until it recovers. Existing cover still pays.",
          cls: "warn",
        }
      : { t: "Open", tip: "Taking deposits and covering new trades.", cls: "ok" };

  return (
    <div className="page earn">
      <Header live={live} />

      <section className="earn-hero">
        <div className="panel ehero-yield">
          <span className="lbl">Vault yield{stats.aprDays ? `, last ${Math.round(stats.aprDays)} days` : ""}</span>
          {stats.apr != null ? <b className="apr">{pct(stats.apr)}</b> : <b className="apr muted">New</b>}
          <span className="muted sub">
            {stats.apr != null ? "a year, in USDC. " : "Yield shows after the vault's first day. "}
            Paid from easy.perp's trading fees ({stats.stakerSharePct}% of every fee). Your balance grows by itself; nothing to
            claim.
          </span>
          <div className="meter" role="img" aria-label={`Vault ${pct(fill, 0)} full`}>
            <i style={{ width: `${fill * 100}%` }} />
          </div>
          <span className="muted small">
            {compact(stats.totalAssets ?? 0)} staked of {compact(stats.maxTotalAssets ?? 0)} cap
          </span>
        </div>

        <div className="panel ehero-mine">
          <span className="lbl">Your stake</span>
          {signedIn && mine ? (
            <>
              <b className="mine">{fmt(mine.value)}</b>
              <span className="muted sub">
                {mine.value > 0 ? `${pct(mine.shareOfVault, 3)} of the vault` : "Nothing staked yet"}
                {mine.value > 0 && stats.apr != null
                  ? ` · about ${fmt((mine.value * stats.apr) / 365, 3)} a day at today's yield`
                  : ""}
              </span>
              {!open && !w && (
                <div className="row">
                  <button type="button" className="btn pri" onClick={() => setOpen("deposit")} disabled={busy || stats.paused}>
                    <Icon n="arrow" /> Stake
                  </button>
                  <button type="button" className="btn" onClick={() => setOpen("withdraw")} disabled={busy || mine.value <= 0}>
                    Withdraw
                  </button>
                </div>
              )}
              {!open && !w && (
                <p className="risk-line">
                  <Icon n="warn" /> You can lose money: the vault pays out when traders win.
                </p>
              )}
              {open === "deposit" && (
                <div className="eform">
                  <label className="lbl" htmlFor="stake-amt">
                    Amount (USDC)
                  </label>
                  <div className="row">
                    <input
                      id="stake-amt"
                      name="stake-amount"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      value={amount}
                      placeholder="e.g. 50…"
                      aria-invalid={amt > max}
                      aria-describedby={amt > max ? "stake-err" : undefined}
                      onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                    />
                    <button type="button" className="btn sm" onClick={() => setAmount(String(Math.floor(max * 100) / 100))}>
                      Max
                    </button>
                  </div>
                  {amt > max && (
                    <span className="eerr" id="stake-err" role="alert">
                      That's more than you have. Enter {fmt(max)} or less, or tap Max.
                    </span>
                  )}
                  <span className="muted small">
                    {live ? "In your wallet" : "Trading balance"}: {fmt(max)}
                    {amt > 0 && stats.apr != null ? ` · about ${fmt((amt * stats.apr) / 12)} a month at today's yield` : ""}
                  </span>
                  <p className="fine">
                    Withdrawals take {COOLDOWN_DAYS} days. During the wait, losses still apply and gains don't.
                  </p>
                  <div className="row">
                    <button
                      type="button"
                      className="btn pri"
                      disabled={busy || !(amt >= 1) || amt > max}
                      onClick={() => run("deposit", amt)}
                    >
                      {busy ? "Approving…" : amt >= 1 ? `Stake ${fmt(amt)}` : "Stake"}
                    </button>
                    <button type="button" className="btn" onClick={() => setOpen(null)} disabled={busy}>
                      Cancel
                    </button>
                  </div>
                  <p className="risk-line">
                    <Icon n="warn" /> You can lose money: the vault pays out when traders win.
                  </p>
                </div>
              )}
              {open === "withdraw" && (
                <div className="eform">
                  <p className="m0">
                    Withdraw everything (<b>{fmt(mine.value)}</b>)? It takes {COOLDOWN_DAYS} days. You'll get the lower of today's
                    value and the value when it's ready.
                  </p>
                  <div className="row">
                    <button type="button" className="btn pri" disabled={busy} onClick={() => run("request")}>
                      {busy ? "Approving…" : "Start withdrawal"}
                    </button>
                    <button type="button" className="btn" onClick={() => setOpen(null)} disabled={busy}>
                      Keep staking
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <b className="mine muted">$0.00</b>
              <span className="muted sub">Sign in to stake. Demo money first, real USDC when you go live.</span>
              {stats?.apr != null && <Estimate apr={stats.apr} days={stats.aprDays} />}
              <button type="button" className="btn pri auto" onClick={account.signIn}>
                Sign in
              </button>
            </>
          )}
        </div>
      </section>

      {w && (
        <section className={`panel ewd ${ready ? "ready" : ""}`}>
          <div className="ewd-h">
            <Icon n={ready ? "check" : "prac"} />
            <b>{ready ? "Your withdrawal is ready" : `Withdrawal ready in ${timeLeft(w.unlockTs - now)}`}</b>
          </div>
          <div className="kv">
            <span>Value when you asked</span>
            <span>{fmt(w.valueAtRequest)}</span>
            <span>Value now</span>
            <span>{fmt(w.valueNow)}</span>
            <span className="tot">You'll get</span>
            <span className="tot">{fmt(Math.min(w.valueAtRequest, w.valueNow))}</span>
          </div>
          <p className="fine">The lower of the two, so nobody can leave just ahead of a loss and leave it to the others.</p>
          <div className="row">
            <button type="button" className="btn pri" disabled={!ready || busy} onClick={() => run("complete")}>
              {busy ? "Approving…" : ready ? `Withdraw ${fmt(Math.min(w.valueAtRequest, w.valueNow))}` : "Not ready yet"}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => run("cancel")}>
              Cancel and keep staking
            </button>
            {!live && !ready && (
              <button type="button" className="btn sm" onClick={demoSkipCooldown}>
                Skip {COOLDOWN_DAYS} days (demo)
              </button>
            )}
          </div>
        </section>
      )}

      <section className="etiles">
        <div className="panel etile">
          <span className="lbl" tabIndex={0} data-tip={status.tip}>
            Status <Ti />
          </span>
          <b className={status.cls}>
            <i className={`dot ${status.cls}`} /> {status.t}
          </b>
        </div>
        <div className="panel etile">
          <span
            className="lbl"
            tabIndex={0}
            data-tip="The most the vault could still owe traders on cover that's running now. It can't be withdrawn, so stakers always leave at a fair price."
          >
            Set aside for traders <Ti />
          </span>
          <b>{compact(stats.reserved ?? 0)}</b>
        </div>
        <div className="panel etile">
          <span
            className="lbl"
            tabIndex={0}
            data-tip={`Borrow fees paid back to traders today. The vault pays out at most ${compact(stats.dailyPayoutCap ?? 0)} a day; anything above waits for tomorrow.`}
          >
            Paid back today <Ti />
          </span>
          <b>{compact(stats.paidToday ?? 0)}</b>
        </div>
        <div className="panel etile">
          <span className="lbl" tabIndex={0} data-tip="Charged once per trade on its size, when it opens.">
            Fee per trade <Ti />
          </span>
          <b>{((stats.feeBps ?? 0) / 100).toFixed(2)}%</b>
        </div>
      </section>

      <HowItEarns feeBps={stats.feeBps ?? 0} sharePct={stats.stakerSharePct ?? 0} live={live} />
    </div>
  );
}

/** The money flow on one worked example, then the risks as short chips (details in each tooltip). */
function HowItEarns({ feeBps, sharePct, live }: { feeBps: number; sharePct: number; live: boolean }) {
  const trade = 1000;
  const fee = (trade * feeBps) / 10_000;
  const toVault = (fee * sharePct) / 100;
  const usd = (v: number) => `$${v.toFixed(2)}`;
  return (
    <section className="panel ehow" aria-labelledby="ehow-h">
      <h2 id="ehow-h">How it earns</h2>
      <div className="eflow">
        <div className="enode">
          <span className="eico">
            <Icon n="candles" />
          </span>
          <small>A trader opens</small>
          <b>{fmt(trade, 0)}</b>
        </div>
        <div className="earrow" aria-hidden="true">
          <span>{(feeBps / 100).toFixed(2)}% fee</span>
          <Icon n="arrow" />
        </div>
        <div className="enode">
          <small>Fee {usd(fee)}</small>
          <div
            className="esplit"
            role="img"
            aria-label={`${sharePct}% of the fee goes to the vault, ${100 - sharePct}% to easy.perp`}
          >
            <i style={{ flexBasis: `${sharePct}%` }}>{sharePct}% vault</i>
            <i>{100 - sharePct}%</i>
          </div>
          <span className="ekey">
            <b>{usd(toVault)}</b> to the vault
          </span>
        </div>
        <div className="earrow" aria-hidden="true">
          <span>over a day</span>
          <Icon n="arrow" />
        </div>
        <div className="enode evault">
          <span className="eico">
            <Icon n="coins" />
          </span>
          <b>Vault</b>
          <ul className="eout">
            <li tabIndex={0} data-tip="Each trader's borrow fee for their first 24 hours, up to a yearly cap.">
              <Icon n="undo" /> Pays back traders' first day
            </li>
            <li className="you" tabIndex={0} data-tip="Shared by stakers in proportion to their stake.">
              <Icon n="check" /> The rest is your yield
            </li>
          </ul>
        </div>
      </div>
      <ul className="erisks" aria-label="Before you stake">
        <li
          className="bad"
          tabIndex={0}
          data-tip="If borrow fees run very high for a long time, the vault pays out more than it earns. In 22,000 simulations since 2020 it never lost money over 6 months, but the future can differ."
        >
          <Icon n="warn" /> You can lose money <Ti />
        </li>
        <li tabIndex={0} data-tip="You get the lower of the value when you ask and when it's ready.">
          <Icon n="prac" /> Withdrawals take {COOLDOWN_DAYS} days <Ti />
        </li>
        <li
          tabIndex={0}
          data-tip="A daily payout cap, a loss limit that stops new cover, and a pause of up to 72 hours. No one can change these beyond fixed bounds."
        >
          <Icon n="grid" /> Built-in limits <Ti />
        </li>
        {live && (
          <li className="bad" tabIndex={0} data-tip="The vault program is new. Only stake what you can afford to lose.">
            <Icon n="warn" /> New code <Ti />
          </li>
        )}
      </ul>
    </section>
  );
}

function Header({ live }: { live: boolean }) {
  return (
    <div className="page-h">
      <h1>Earn</h1>
      <span
        className={`chipi ${live ? "" : "demo-chip"}`}
        tabIndex={0}
        data-tip={live ? "Real USDC in the vault program on Solana." : "A simulated vault with demo money. Nothing real moves."}
      >
        {live ? "Live · Solana" : "Demo · simulated"} <Ti />
      </span>
    </div>
  );
}

/** What an amount would earn at the recent yield: an illustration, not a promise. */
function Estimate({ apr, days }: { apr: number; days?: number | null }) {
  const [amt, setAmt] = useState(1000);
  const month = (amt * apr) / 12;
  return (
    <div className="eest">
      <label htmlFor="est-amt" className="lbl">
        If you staked
      </label>
      <div className="eest-row">
        <span className="eest-in">
          $
          <input
            id="est-amt"
            type="number"
            inputMode="decimal"
            min={0}
            step={100}
            value={amt}
            onChange={(e) => setAmt(Math.max(0, Number(e.target.value) || 0))}
          />
        </span>
        <span aria-hidden="true">→</span>
        <b>
          about ${month.toFixed(2)} <small>a month</small>
        </b>
      </div>
      <p className="muted small m0">
        At {days ? `the last ${Math.round(days)} days'` : "today's"} {(apr * 100).toFixed(1)}% a year. Yield changes with trading,
        and the vault can lose money.
      </p>
    </div>
  );
}
