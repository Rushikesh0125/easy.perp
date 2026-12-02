import { createSolanaRpc } from "@solana/kit";

/** RPC_URL from the environment (Helius/Triton), else the public mainnet endpoint (rate-limited). */
export const rpcUrl = () => process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
export const makeRpc = (url = rpcUrl()) => createSolanaRpc(url);
export type Rpc = ReturnType<typeof makeRpc>;
