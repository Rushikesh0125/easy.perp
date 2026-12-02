/* The user's real embedded Solana wallet (Privy mode): address, live SOL/USDC balances, deposit QR, key export. */
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useAuth } from "../auth/store";
import { refreshBalances } from "../lib/api";
import { toast } from "../store";
import { Icon, Ti } from "./Icons";

export function WalletPanel() {
  const { wallet, balances, phase, error, api } = useAuth();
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
              data-tip="Created for you at sign-in. Only you can sign with it; easy.perp never holds the key."
            >
              You own this wallet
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
            <button type="button" className="btn sm" onClick={() => api?.exportWallet().catch((e) => toast(String(e)))}>
              Export key
            </button>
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
