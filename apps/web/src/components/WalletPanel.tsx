/* The user's real embedded Solana wallet (Privy mode): address, live SOL/USDC balances, deposit QR, key export. */
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useAuth } from "../auth/store";
import { refreshBalances } from "../lib/api";
import { discoverWallets, extWallet, useExt } from "../lib/extWallet";
import { toast } from "../store";
import { Icon, Ti } from "./Icons";

export function WalletPanel() {
  const { wallet, balances, phase, error, api, walletKind, externalOn } = useAuth();
  const external = walletKind === "external";
  const [qr, setQr] = useState("");
  const [showQr, setShowQr] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!wallet) return;
    // solana: URI with the USDC mint so wallet apps prefill the token.
    QRCode.toDataURL(`solana:${wallet}?spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, {
      margin: 1,
      width: 180,
    })
      .then(setQr)
      .catch(() => setQr(""));
  }, [wallet]);
  const copy = () =>
    navigator.clipboard?.writeText(wallet ?? "").then(
      () => toast("Address copied"),
      () => toast("Copy blocked here. Select the address instead."),
    );
  const refresh = async () => {
    setBusy(true);
    await refreshBalances();
    setBusy(false);
  };
  return (
    <section className="panel">
      <h2>Solana wallet</h2>
      {!wallet ? (
        <p className="muted" style={{ margin: 0 }}>
          {phase === "wallet" ? "Creating your wallet…" : (error ?? "Wallet not ready yet.")}
        </p>
      ) : (
        <>
          <div className="bigv">
            {balances ? `${balances.usdc.toFixed(2)}` : "—"} <span style={{ fontSize: 14 }}>USDC</span>
            <span className="muted" style={{ fontSize: 14, marginLeft: 10 }}>
              {balances ? `${balances.sol.toFixed(4)} SOL` : ""}
            </span>
          </div>
          <div className="addr">
            {wallet}
            <button
              type="button"
              className="ibtn"
              style={{ width: 36, height: 36 }}
              onClick={copy}
              aria-label="Copy wallet address"
            >
              <Icon n="copy" />
            </button>
          </div>
          <div className="row">
            <span
              className="chipi"
              tabIndex={0}
              data-tip={
                external
                  ? "Your own wallet app signs every trade. easy.perp never holds the key."
                  : "Created for you at sign-in. Only you can sign with it; easy.perp never holds the key."
              }
            >
              {external ? "Your wallet app" : "You own this wallet"}
              <Ti />
            </span>
            <span
              className="chipi"
              tabIndex={0}
              data-tip="Sign in with the same Google account to get it back. You can also export the key to Phantom or another wallet."
            >
              Recovery
              <Ti />
            </span>
          </div>
          <div className="row">
            <button type="button" className="btn sm" onClick={() => setShowQr((v) => !v)} aria-expanded={showQr}>
              {showQr ? "Hide deposit" : "Deposit USDC"}
            </button>
            <button type="button" className="btn sm" onClick={refresh} disabled={busy}>
              {busy ? "Refreshing…" : "Refresh"}
            </button>
            {!external && (
              <button type="button" className="btn sm" onClick={() => api?.exportWallet().catch((e) => toast(String(e)))}>
                Export key
              </button>
            )}
          </div>
          {showQr && (
            <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
              <img
                src={qr}
                alt="Deposit address QR code"
                width={180}
                height={180}
                style={{ background: "#fff", borderRadius: 8, padding: 6 }}
              />
              <p className="muted" style={{ margin: 0, fontSize: 12.5, maxWidth: 260 }}>
                Send USDC on <b>Solana</b> to this address. Network fees for trades are covered by easy.perp. Live trading is not
                switched on yet, so trades still use demo funds.
              </p>
            </div>
          )}
          {externalOn && phase === "in" && <OutsideWallet />}
          {error && phase === "in" && (
            <p className="fine" style={{ textAlign: "left", margin: 0 }}>
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Trade from Phantom, Solflare or another installed wallet instead of the one made at sign-in. */
function OutsideWallet() {
  const { wallets, active, busy } = useExt();
  const { wallet, walletKind } = useAuth();
  useEffect(discoverWallets, []);
  if (walletKind === "external")
    return (
      <div className="xw">
        <p className="muted">
          {active ? (
            <>
              Trades are signed in <b>{active.wallet.name}</b>.
            </>
          ) : (
            "Trades are signed in your wallet app. Connect it to sign."
          )}
        </p>
        <div className="row">
          {!active &&
            wallets.map((w) => (
              <button key={w.name} type="button" className="btn sm" onClick={() => extWallet.reconnect(w)}>
                <img src={w.icon} alt="" width={18} height={18} /> Connect {w.name}
              </button>
            ))}
          <button type="button" className="btn sm" disabled={busy} onClick={extWallet.unlink}>
            Use my Google wallet
          </button>
        </div>
        {!active && wallets.length === 0 && (
          <p className="fine">No wallet app found in this browser for {wallet?.slice(0, 4)}….</p>
        )}
      </div>
    );
  return (
    <div className="xw">
      <p className="muted">
        Prefer your own wallet app? Link it and trades are signed there. You'll sign a short message to prove it's yours; it costs
        nothing.
      </p>
      {wallets.length ? (
        <div className="row">
          {wallets.map((w) => (
            <button key={w.name} type="button" className="btn sm" disabled={busy} onClick={() => extWallet.link(w)}>
              <img src={w.icon} alt="" width={18} height={18} /> {busy ? "Waiting for the wallet…" : `Use ${w.name}`}
            </button>
          ))}
        </div>
      ) : (
        <p className="fine">No Solana wallet app found in this browser (Phantom, Solflare, Backpack…).</p>
      )}
    </div>
  );
}
