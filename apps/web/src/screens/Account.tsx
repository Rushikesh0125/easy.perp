import { money } from "@easyperp/core";
import { AUTH_MODE, useAuth } from "../auth/store";
import { ConfirmButton } from "../components/Bits";
import { Icon, Ti } from "../components/Icons";
import { WalletPanel } from "../components/WalletPanel";
import { account, actions, toast, useApp, VENUE } from "../store";

function Appearance() {
  const mode = useApp((s) => s.mode);
  return (
    <section className="panel">
      <h2>Appearance</h2>
      <div className="seg" role="group" aria-label="Theme">
        {(["dark", "light"] as const).map((m) => (
          <button
            type="button"
            key={m}
            className={mode === m ? "on" : ""}
            aria-pressed={mode === m}
            onClick={() => actions.setMode(m)}
          >
            {m === "dark" ? "Dark" : "Light"}
          </button>
        ))}
      </div>
    </section>
  );
}

export function Account() {
  const s = useApp();
  const authPhase = useAuth((a) => a.phase);
  const canLive = AUTH_MODE === "privy" && authPhase === "in";
  if (!s.user)
    return (
      <div className="page">
        <div className="page-h">
          <h1>Account</h1>
        </div>
        <div className="blank">
          <b>Explore first, sign in when ready</b>
          <span className="muted">Sign in creates a Solana wallet you own and adds demo funds.</span>
          <button type="button" className="btn pri auto" onClick={account.signIn}>
            Sign in
          </button>
        </div>
        <div className="acct">
          <Appearance />
        </div>
      </div>
    );
  const copy = () => {
    try {
      navigator.clipboard.writeText(s.wallet.addr).then(
        () => toast("Address copied"),
        () => toast("Copy blocked here. Select the address instead."),
      );
    } catch {
      toast("Copy blocked here. Select the address instead.");
    }
  };
  return (
    <div className="page">
      <div className="page-h">
        <h1>Account</h1>
        <span className="chipi">{AUTH_MODE === "privy" ? `${s.user.name} · Google` : "Demo trader · Google (simulated)"}</span>
      </div>
      <div className="acct">
        {AUTH_MODE === "privy" ? (
          <WalletPanel />
        ) : (
          <section className="panel">
            <h2>Solana wallet</h2>
            <div className="bigv">
              {money(s.wallet.usdc)} <span className="fs-base">USDC</span>
            </div>
            <div className="addr">
              {s.wallet.addr}
              <button type="button" className="ibtn i36" onClick={copy} aria-label="Copy wallet address">
                <Icon n="copy" />
              </button>
            </div>
            <div className="row">
              <span
                className="chipi"
                tabIndex={0}
                data-tip="This wallet was created for you at sign-in. You own it. Funds here are not used for trading until you move them."
              >
                You own this wallet
                <Ti />
              </span>
              <span
                className="chipi"
                tabIndex={0}
                data-tip="Recover access by signing in with the same Google account. You can also export the key to another wallet app (disabled in this demo)."
              >
                Recovery
                <Ti />
              </span>
            </div>
            <div className="row">
              <button type="button" className="btn sm" onClick={account.deposit}>
                + Deposit $100 demo
              </button>
              <button type="button" className="btn sm" disabled={s.wallet.usdc < 1} onClick={account.withdraw}>
                Withdraw
              </button>
            </div>
          </section>
        )}
        <section className="panel">
          <h2>Trading balance</h2>
          <div className="bigv">
            {s.venueMode === "live" ? (s.walletUsdc == null ? "—" : money(s.walletUsdc)) : money(s.trading)}
          </div>
          <div className="flow">
            <span>Wallet</span>
            <i />
            <span>Trading</span>
          </div>
          {s.venueMode === "live" ? (
            <p className="muted m0 fs-s">
              Live trades are paid straight from your wallet's USDC and pay back into it. There is nothing to move.
            </p>
          ) : AUTH_MODE === "privy" ? (
            <div className="row">
              <button type="button" className="btn sm" onClick={() => account.demoFunds(100)}>
                + $100 demo funds
              </button>
              <span
                className="chipi"
                tabIndex={0}
                data-tip="Trades use demo funds until live trading on Jupiter is switched on. Your real wallet balance is not touched."
              >
                Demo until live
                <Ti />
              </span>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="btn sm" disabled={s.wallet.usdc < 1} onClick={() => account.move("wallet")}>
                Move ${Math.min(100, Math.floor(s.wallet.usdc))} in
              </button>
              <button type="button" className="btn sm" disabled={s.trading < 1} onClick={() => account.move("trading")}>
                Move ${Math.min(100, Math.floor(s.trading))} out
              </button>
            </div>
          )}
          <p className="muted m0 fs-s">Open trades hold {money(s.positions.reduce((a, p) => a + p.coll, 0))} as collateral.</p>
        </section>
        <section className="panel">
          <h2>Trading defaults</h2>
          <div className="step">
            <span className="lbl">Risk budget</span>
            <button type="button" onClick={() => actions.nudgeBudget(-1)} aria-label="Lower risk budget">
              −
            </button>
            <b aria-live="polite">{money(s.budget, 0)}</b>
            <button type="button" onClick={() => actions.nudgeBudget(1)} aria-label="Raise risk budget">
              +
            </button>
          </div>
          <label className="lbl" htmlFor="venue">
            Execution venue
          </label>
          <select
            className="select"
            id="venue"
            value={s.venueMode}
            onChange={(e) => {
              const m = e.target.value as "sim" | "live";
              actions.setVenue(m);
              toast(m === "live" ? "Live trading on: trades use real USDC from your wallet" : "Back to demo trading");
            }}
          >
            <option value="sim">{VENUE.label} · demo</option>
            <option value="live" disabled={!canLive}>
              {VENUE.label} · live (real funds){canLive ? "" : " · sign in with Google first"}
            </option>
          </select>
          <span className="lbl">Settlement chain</span>
          <b>Solana</b>
        </section>
        <Appearance />
        <section className="panel">
          <h2>Demo controls</h2>
          <button
            type="button"
            className="toggle"
            aria-pressed={s.failNext}
            onClick={() => actions.set({ failNext: !s.failNext })}
          >
            <span className="sw2" />
            <span>Make the next order fail (to see refunds)</span>
          </button>
          <div className="row">
            <ConfirmButton className="btn sm" confirm="Reset all demo trades" onConfirm={() => account.reset("Demo reset")}>
              Reset demo
            </ConfirmButton>
            <button type="button" className="btn sm" onClick={() => account.signOut()}>
              Sign out
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
