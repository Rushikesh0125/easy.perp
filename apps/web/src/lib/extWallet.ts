/* Outside wallets (Phantom, Solflare, Backpack…) through Wallet Standard, without extra packages: wallets announce
   themselves with the `wallet-standard:register-wallet` event. The server switches it on (EXTERNAL_WALLETS=1); the
   user links one by signing walletLinkMessage, and from then on trades are signed by that wallet. */
import { walletLinkMessage } from "@easyperp/core";
import { getBase64Decoder } from "@solana/kit";
import { create } from "zustand";
import { useAuth } from "../auth/store";
import { toast } from "../store";
import { api, refreshBalances } from "./api";

type Account = { address: string; publicKey: Uint8Array; chains: readonly string[]; features: readonly string[] };
export interface StdWallet {
  name: string;
  icon: string;
  chains: readonly string[];
  accounts: readonly Account[];
  features: Record<string, unknown>;
}
type Connect = { connect(i?: { silent?: boolean }): Promise<{ accounts: readonly Account[] }> };
type Disconnect = { disconnect(): Promise<void> };
type SignMessage = { signMessage(...i: { account: Account; message: Uint8Array }[]): Promise<{ signature: Uint8Array }[]> };
type SignTx = {
  signTransaction(
    ...i: { account: Account; transaction: Uint8Array; chain?: string }[]
  ): Promise<{ signedTransaction: Uint8Array }[]>;
};

const CHAIN = "solana:mainnet";
const REMEMBER = "ep.extwallet";
const usable = (w: StdWallet) =>
  w.chains.some((c) => c.startsWith("solana:")) &&
  "standard:connect" in w.features &&
  "solana:signTransaction" in w.features &&
  "solana:signMessage" in w.features;

interface ExtState {
  /** Wallets installed in this browser that can sign Solana transactions and messages. */
  wallets: StdWallet[];
  /** The wallet trades are signed with, once connected (only while the account's trading wallet is external). */
  active: { wallet: StdWallet; account: Account } | null;
  busy: boolean;
}
export const useExt = create<ExtState>(() => ({ wallets: [], active: null, busy: false }));

/* ---------- discovery (the Wallet Standard app side) ---------- */
let started = false;
export function discoverWallets() {
  if (started || typeof window === "undefined") return;
  started = true;
  const add = (...ws: StdWallet[]) => {
    const now = useExt.getState().wallets;
    const next = [...now, ...ws.filter((w) => usable(w) && !now.includes(w))];
    if (next.length !== now.length) useExt.setState({ wallets: next });
    return () => useExt.setState({ wallets: useExt.getState().wallets.filter((w) => !ws.includes(w)) });
  };
  const app = { register: add };
  window.addEventListener("wallet-standard:register-wallet", (e) => {
    try {
      (e as CustomEvent<(a: typeof app) => void>).detail(app);
    } catch {}
  });
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: app }));
}

const solAccount = (accounts: readonly Account[]) =>
  accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? accounts[0];

async function connect(w: StdWallet, silent = false) {
  const { accounts } = await (w.features["standard:connect"] as Connect).connect(silent ? { silent: true } : undefined);
  const account = solAccount(accounts);
  if (!account) throw new Error(`${w.name} didn't share an account`);
  return account;
}

/** Sign a trade with the linked outside wallet. */
export async function signWithExternal(tx: Uint8Array) {
  const a = useExt.getState().active;
  const want = useAuth.getState().wallet;
  if (!a || a.account.address !== want) throw new Error("Reconnect your wallet in Account to sign");
  const [out] = await (a.wallet.features["solana:signTransaction"] as SignTx).signTransaction({
    account: a.account,
    transaction: tx,
    chain: CHAIN,
  });
  if (!out) throw new Error("The wallet returned nothing");
  return out.signedTransaction;
}

/** After sign-in, if the account trades from an outside wallet, reconnect it quietly when the wallet allows. */
export async function resumeExternal() {
  const { walletKind, wallet } = useAuth.getState();
  if (walletKind !== "external" || useExt.getState().active?.account.address === wallet) return;
  discoverWallets();
  let name: string | null = null;
  try {
    name = localStorage.getItem(REMEMBER);
  } catch {}
  // Wallets register asynchronously; give them a moment.
  for (let i = 0; i < 10 && !useExt.getState().wallets.some((w) => w.name === name); i++)
    await new Promise((r) => setTimeout(r, 200));
  const w = useExt.getState().wallets.find((x) => x.name === name);
  if (!w) return;
  try {
    const account = await connect(w, true);
    if (account.address === wallet) useExt.setState({ active: { wallet: w, account } });
  } catch {}
}

export const extWallet = {
  /** Connect, prove ownership by signing the link message, and make it the trading wallet. */
  async link(w: StdWallet) {
    const s = useAuth.getState();
    if (!s.api) return toast("Sign in first.");
    useExt.setState({ busy: true });
    try {
      const account = await connect(w);
      const sub = s.accountId;
      if (!sub) throw new Error("finish signing in first");
      const issuedAt = Date.now();
      const message = new TextEncoder().encode(walletLinkMessage(sub, account.address, issuedAt));
      const [sig] = await (w.features["solana:signMessage"] as SignMessage).signMessage({ account, message });
      if (!sig) throw new Error("The wallet didn't sign");
      const r = await api<{ wallet: string }>("/me/wallet", {
        method: "PUT",
        json: { wallet: account.address, issuedAt, signature: getBase64Decoder().decode(sig.signature) },
      });
      try {
        localStorage.setItem(REMEMBER, w.name);
      } catch {}
      useExt.setState({ active: { wallet: w, account } });
      useAuth.setState({ wallet: r.wallet, walletKind: "external", balances: null });
      refreshBalances();
      toast(`Trading from ${w.name} now.`);
    } catch (e) {
      toast(`Couldn't link the wallet: ${(e as Error).message}`);
    } finally {
      useExt.setState({ busy: false });
    }
  },
  /** Back to the wallet made at Google sign-in. */
  async unlink() {
    useExt.setState({ busy: true });
    try {
      const r = await api<{ wallet: string }>("/me/wallet", { method: "DELETE" });
      const a = useExt.getState().active;
      await (a?.wallet.features["standard:disconnect"] as Disconnect | undefined)?.disconnect().catch(() => {});
      useExt.setState({ active: null });
      useAuth.setState({ wallet: r.wallet, walletKind: "embedded", balances: null });
      refreshBalances();
      toast("Trading from your Google wallet again.");
    } catch (e) {
      toast(`Couldn't switch back: ${(e as Error).message}`);
    } finally {
      useExt.setState({ busy: false });
    }
  },
  async reconnect(w: StdWallet) {
    try {
      const account = await connect(w);
      if (account.address !== useAuth.getState().wallet)
        return toast(`${w.name} is on a different account. Switch to ${useAuth.getState().wallet?.slice(0, 4)}… in the wallet.`);
      useExt.setState({ active: { wallet: w, account } });
    } catch (e) {
      toast(`Couldn't connect: ${(e as Error).message}`);
    }
  },
};
