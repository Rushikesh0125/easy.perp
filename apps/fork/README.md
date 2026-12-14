# Test network (mainnet fork)

The test deployment, **https://easyperp-fork.jadhav-rushikesh-ggl.workers.dev**, trades against a copy of Solana
mainnet instead of mainnet. Jupiter Perps' real program and accounts are on it, and all money is test money.

## For judges: how to test

1. Open the link and **Sign in** with Google. Your wallet is created for you and gets **$500 test USDC** and a
   little test SOL for fees right away.
2. Draw a trade on the chart (or tap **Goes up** / **Goes down**), then confirm. The **Test** pill in the header
   means orders go to the test network.
3. Watch it fill in **Positions**: move the exit, close it, and read the receipt.
4. Out of money? **Account → Add test funds** tops you back up to $500.
5. **Earn**: stake test USDC in the funding vault (it starts with $10,000 from a test staker) and see the fees
   trades pay into it.

Nothing here is real: no real funds move. If the test network restarts, open trades from before are cleared and
your test money comes back the next time you sign in.

## How it runs

| Piece | Where | What |
| --- | --- | --- |
| App + API | Cloudflare Worker `easyperp-fork` (`wrangler.jsonc` → `env.fork`) | `NETWORK=fork`: test money at sign-in (`apps/api/src/fork.ts`) |
| Fork | Google Cloud e2-micro `easy-perp-fork`, us-east1-c, IP 35.243.135.235 | Surfpool mainnet fork (`vm/surfpool.sh`) |
| Vault | same VM, `vault.service` | after every fork start: installs the funding vault program (`onchain/target/deploy/funding_vault.so`), sets it up (2 bps fee, SOL/ETH/BTC markets) and stakes $10,000 (`apps/api/scripts/fork-vault.ts`) |
| Keeper | same VM | `apps/api/scripts/fork-keeper.ts`, bundled: fills orders like Jupiter's keeper, keeps oracle prices fresh |
| HTTPS | same VM, Caddy on `35-243-135-235.sslip.io` | only paths under the secret key reach the fork; also relays Coinbase price history |

Secrets live in `.secrets/` (git-ignored): `fee-payer.json` (the test network's throwaway fee payer), `admin.json`
and `staker.json` (the fork vault's admin and test staker) and `rpc-key` (the URL path key). Make them once with `node scripts/fork-secrets.mjs` from `apps/api` (keeps existing ones).

### Deploy

```sh
# the VM (fork, keeper, Caddy). RESET_FORK=1 starts over from a fresh copy of mainnet.
FORK_API=https://easyperp-fork.jadhav-rushikesh-ggl.workers.dev/api pnpm --dir apps/fork deploy

# the app
pnpm --dir apps/web build
cd apps/api && npx wrangler d1 migrations apply easyperp-fork --env fork --remote && npx wrangler deploy --env fork
```

Worker secrets (`wrangler secret put … --env fork`): `PRIVY_APP_ID`, `PRIVY_VERIFICATION_KEY`, `PRIVY_APP_SECRET`,
`ANTHROPIC_API_KEY`, `RPC_URL` (`https://35-243-135-235.sslip.io/<rpc-key>`), `FEE_PAYER_KEY` (contents of
`.secrets/fee-payer.json`), `CANDLES_PROXY` (`https://35-243-135-235.sslip.io/<rpc-key>/coinbase`).

### The CoinGecko version

`easyperp-v2` is the same app with CoinGecko market data on. It has its own database and uses the same fork.
From `apps/api`, after building the web app:

```sh
npx wrangler d1 migrations apply easyperp-longtail --env v2 --remote && npx wrangler deploy --env v2
node scripts/v2-secrets.mjs   # only when a secret changes
npx tsx scripts/check-coingecko.ts  # live check of every CoinGecko call
```

### Check on it

```sh
gcloud compute ssh easy-perp-fork --zone us-east1-c --command "systemctl is-active surfpool keeper vault caddy; sudo journalctl -u keeper -n 20 -o cat"
```

The trading test runs against the cloud fork from a local API (launch config `api-fork-container`, env
`apps/api/.e2e/trade-container.env`): `E2E_RPC=<fork url> E2E_API=http://127.0.0.1:8792/api npx tsx scripts/e2e-trade.ts`.
