/* Privy, headless: our own sign-in UI calls Google OAuth, then we create the embedded Solana wallet ourselves
   (Privy's createOnLogin does not run for headless logins), register it with our API, and expose signing. */

import { PrivyProvider, useLoginWithOAuth, usePrivy } from "@privy-io/react-auth";
import { useCreateWallet, useExportWallet, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { type ReactNode, useEffect, useRef } from "react";
import { api, refreshBalances } from "../lib/api";
import { resumeExternal } from "../lib/extWallet";
import { welcomeTestFunds } from "../lib/network";
import { useApp } from "../store";
import { onbFlag, PRIVY_APP_ID, useAuth } from "./store";

export function PrivyAuth({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["google"],
        embeddedWallets: { solana: { createOnLogin: "off" }, showWalletUIs: false },
        appearance: { walletChainType: "solana-only" },
      }}
    >
      <PrivyBridge />
      {children}
    </PrivyProvider>
  );
}

type LinkedWallet = { type: string; chainType?: string; walletClientType?: string; address?: string };

function PrivyBridge() {
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy();
  const { initOAuth, state: oauth } = useLoginWithOAuth({
    onError: (e) => useAuth.setState({ phase: "error", error: String(e) }),
  });
  const { wallets, ready: walletsReady } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useSignTransaction();
  const { exportWallet } = useExportWallet();
  const creating = useRef(false);
  const registered = useRef<string | null>(null);

  const embedded = (user?.linkedAccounts as LinkedWallet[] | undefined)?.find(
    (a) => a.type === "wallet" && a.chainType === "solana" && a.walletClientType === "privy",
  );
  const wallet = wallets.find((w) => w.address === embedded?.address);

  // Expose actions (re-bound whenever the hooks' closures change).
  useEffect(() => {
    useAuth.setState({
      api: {
        signIn: async () => {
          onbFlag.set();
          useAuth.setState({ phase: "oauth", error: undefined });
          await initOAuth({ provider: "google" });
        },
        signOut: async () => {
          await logout();
          registered.current = null;
          useAuth.setState({
            phase: "out",
            email: undefined,
            wallet: undefined,
            walletKind: undefined,
            accountId: undefined,
            balances: undefined,
          });
        },
        getToken: () => getAccessToken(),
        signTransaction: async (tx) => {
          if (!wallet) throw new Error("wallet not ready");
          const { signedTransaction } = await signTransaction({
            transaction: tx,
            wallet,
            options: { uiOptions: { showWalletUIs: false } },
          });
          return signedTransaction;
        },
        exportWallet: () => exportWallet(embedded?.address ? { address: embedded.address } : undefined),
      },
    });
  }, [initOAuth, logout, getAccessToken, signTransaction, exportWallet, wallet, embedded?.address]);

  // Drive the phase machine: out → oauth → wallet → register → in.
  useEffect(() => {
    if (!ready) return;
    if (!authenticated) {
      if (oauth.status !== "loading" && useAuth.getState().phase !== "error") useAuth.setState({ phase: "out" });
      return;
    }
    const email = user?.google?.email ?? user?.email?.address;
    if (!embedded?.address) {
      useAuth.setState({ phase: "wallet", email });
      if (!creating.current) {
        creating.current = true;
        createWallet()
          .catch((e) => useAuth.setState({ phase: "error", error: `Could not create your wallet: ${String(e)}` }))
          .finally(() => {
            creating.current = false;
          });
      }
      return;
    }
    if (registered.current === embedded.address) return;
    useAuth.setState({ phase: "register", email, wallet: embedded.address });
    registered.current = embedded.address;
    api<{
      id: string;
      wallet: string;
      kind?: "embedded" | "external";
      external?: boolean;
      testFunds?: { funded: boolean; usdc?: number };
    }>("/me", {
      method: "POST",
      json: { wallet: embedded.address },
    })
      .then((me) => {
        useAuth.setState({
          phase: "in",
          accountId: me.id,
          wallet: me.wallet,
          walletKind: me.kind ?? "embedded",
          externalOn: !!me.external,
        });
        refreshBalances();
        resumeExternal();
        welcomeTestFunds(me.testFunds);
      })
      .catch((e) => {
        // The API may not be configured yet in local dev; the wallet still works.
        useAuth.setState({ phase: "in", error: `Account sync failed: ${(e as Error).message}` });
      });
  }, [ready, authenticated, user, embedded?.address, oauth.status, createWallet]);

  // Mirror into the app state (name + wallet address) and resume onboarding after the Google redirect.
  const phase = useAuth((s) => s.phase);
  useEffect(() => {
    if (phase !== "in") return;
    const a = useAuth.getState();
    const s = useApp.getState();
    useApp.setState({
      user: { name: a.email ?? "Signed in" },
      wallet: { ...s.wallet, addr: a.wallet ?? s.wallet.addr },
      ...(onbFlag.take() ? { onb: 1 } : {}),
    });
  }, [phase]);

  void walletsReady;
  return null;
}
