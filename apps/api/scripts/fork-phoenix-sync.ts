/* Keeps Phoenix's markets live on a LOCAL MAINNET FORK (Surfpool). Phoenix refuses orders when a market's mark price
 * is stale ("OracleMarkPriceUnavailable"). Phoenix's own keepers update it on mainnet, but nothing does on a fork, and
 * Surfpool only copies an account once. So, every few seconds, this:
 *   - moves the fork's clock up to mainnet's slot when the fork falls behind (Surfpool produces slots a bit slower);
 *   - copies Phoenix's PerpAssetMap (every market's mark price; its price parts go stale after 50 slots, about
 *     20 s) and each market account with its spline account (SOL, ETH, BTC) from mainnet onto the fork.
 * Only those accounts are copied: trader accounts and Phoenix's trader registry stay as the fork has them.
 * Side effect: the copied book is mainnet's, so a resting order placed on the fork disappears at the next copy.
 * Reads mainnet (RPC_URL in .dev.vars); writes only to the fork with Surfpool cheat methods. Never point FORK_RPC at mainnet.
 * Usage: tsx scripts/fork-phoenix-sync.ts          one sync
 *        tsx scripts/fork-phoenix-sync.ts watch    every 4 seconds */
import { readFileSync } from "node:fs";
import { phoenixClient } from "@easyperp/phoenix";

const FORK = process.env.FORK_RPC ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(FORK)) throw new Error("FORK_RPC must be a localhost fork");
const MAIN = /^RPC_URL=(.+)$/m.exec(readFileSync(new URL("../.dev.vars", import.meta.url), "utf8"))?.[1]?.trim();
if (!MAIN || /127\.0\.0\.1|localhost/.test(MAIN)) throw new Error("RPC_URL in .dev.vars must be a mainnet RPC");

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

/** Phoenix's PerpAssetMap: per-market oracle and mark prices (decoded with the SDK's decodePerpAssetMap). */
const PERP_ASSET_MAP = "2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC";
const api = phoenixClient(MAIN);
const accounts = [PERP_ASSET_MAP, ...(
  await Promise.all(
    ["SOL", "ETH", "BTC"].map(async (sym) => {
      const m = (await api.api.markets().getMarket(sym)) as { marketPubkey: string; splinePubkey: string };
      return [m.marketPubkey, m.splinePubkey];
    }),
  )
).flat()];

type Info = { value: { data: [string, string]; owner: string; lamports: number } | null };
export async function sync() {
  const [mainSlot, forkSlot] = await Promise.all([rpc<number>(MAIN!, "getSlot", []), rpc<number>(FORK, "getSlot", [])]);
  if (forkSlot < mainSlot) await rpc(FORK, "surfnet_timeTravel", [{ absoluteSlot: mainSlot }]);
  const infos = await rpc<{ value: Info["value"][] }>(MAIN!, "getMultipleAccounts", [accounts, { encoding: "base64" }]);
  await Promise.all(
    infos.value.map((v, i) =>
      v
        ? rpc(FORK, "surfnet_setAccount", [
            accounts[i],
            { lamports: v.lamports, owner: v.owner, data: Buffer.from(v.data[0], "base64").toString("hex") },
          ])
        : null,
    ),
  );
  return { mainSlot, forkSlot };
}

const t = (d = new Date()) => d.toTimeString().slice(0, 8);
if (process.argv[2] === "watch") {
  console.log(`${t()} syncing Phoenix markets onto ${FORK} every 4 s`);
  let fails = 0;
  for (;;) {
    try {
      const { mainSlot, forkSlot } = await sync();
      if (fails) console.log(`${t()} back in sync`);
      fails = 0;
      if (forkSlot < mainSlot - 500) console.log(`${t()} fork was ${mainSlot - forkSlot} slots behind; moved it up`);
    } catch (e) {
      if (fails++ % 10 === 0) console.error(`${t()} sync failed: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
} else {
  console.log(await sync());
}
