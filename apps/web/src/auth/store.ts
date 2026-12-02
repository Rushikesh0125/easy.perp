/* Auth state shared by the app. Filled by PrivyBridge when VITE_PRIVY_APP_ID is set; otherwise sign-in is simulated. */
import { create } from "zustand";

export const PRIVY_APP_ID = (import.meta.env.VITE_PRIVY_APP_ID as string | undefined) || "";
export const AUTH_MODE: "privy" | "sim" = PRIVY_APP_ID ? "privy" : "sim";

export interface AuthApi {
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  getToken: () => Promise<string | null>;
  /** Signs (does not send) a serialized transaction with the embedded wallet. */
  signTransaction: (tx: Uint8Array) => Promise<Uint8Array>;
  exportWallet: () => Promise<void>;
}

export type AuthPhase = "loading" | "out" | "oauth" | "wallet" | "register" | "in" | "error";

export interface AuthState {
  phase: AuthPhase;
  error?: string;
  email?: string;
  /** The trading wallet: the embedded one, or a linked outside wallet (walletKind "external"). */
  wallet?: string;
  walletKind?: "embedded" | "external";
  /** The server allows linking an outside wallet (EXTERNAL_WALLETS=1). */
  externalOn?: boolean;
  /** Our account id (the Privy user id), from POST /me. */
  accountId?: string;
  balances?: { sol: number; usdc: number } | null;
  api: AuthApi | null;
}

export const useAuth = create<AuthState>(() => ({ phase: AUTH_MODE === "sim" ? "out" : "loading", api: null }));

/** Remembers across the Google redirect that the user was in onboarding. */
export const onbFlag = {
  set() {
    try {
      sessionStorage.setItem("ep.onb", "1");
    } catch {}
  },
  take() {
    try {
      const v = sessionStorage.getItem("ep.onb") === "1";
      sessionStorage.removeItem("ep.onb");
      return v;
    } catch {
      return false;
    }
  },
};
