/* Linking an outside wallet (Phantom, Solflare, any Wallet Standard wallet) to a signed-in account: the wallet signs
   this exact text, the server rebuilds it and checks the signature. Replaying a signature only re-links the same
   wallet to the same account, so a short freshness window is enough (no stored nonce). */
export const WALLET_LINK_TTL_MS = 10 * 60_000;

export function walletLinkMessage(account: string, wallet: string, issuedAt: number) {
  return [
    "easy.perp: use this wallet for trading.",
    "",
    "Signing this proves you own the wallet. It costs nothing and moves no funds.",
    "",
    `Wallet: ${wallet}`,
    `Account: ${account}`,
    `Issued: ${new Date(issuedAt).toISOString()}`,
  ].join("\n");
}

/** Fresh enough to accept (a minute of clock skew allowed). */
export const walletLinkFresh = (issuedAt: number, now = Date.now()) =>
  Number.isFinite(issuedAt) && issuedAt <= now + 60_000 && now - issuedAt <= WALLET_LINK_TTL_MS;
