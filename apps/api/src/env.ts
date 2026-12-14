export interface Env {
  DB: D1Database;
  /** One OrderWatch Durable Object per order (alarms drive fills, positions and receipts). */
  ORDER_WATCH?: DurableObjectNamespace;
  /** Single MarketFeed Durable Object: live price WebSocket fan-out. */
  MARKET_FEED?: DurableObjectNamespace;
  VENUE: string;
  /** "fork": the test network. RPC_URL is a Surfpool fork of mainnet; signed-in wallets get test money (src/fork.ts). */
  NETWORK?: string;
  /** Relay to api.exchange.coinbase.com for price history, used when Coinbase refuses the server (src/market/candles.ts). */
  CANDLES_PROXY?: string;
  /** CoinGecko API key: Solana pool candles and onchain token prices (src/market/coingecko.ts). Off when empty. */
  COINGECKO_API_KEY?: string;
  /** "demo" for a free Demo key; anything else (default) uses the Pro API, e.g. an Analyst key. */
  COINGECKO_PLAN?: string;
  /** Privy app id (public) and the dashboard verification key (PEM, ES256). */
  PRIVY_APP_ID?: string;
  PRIVY_VERIFICATION_KEY?: string;
  /** Private Solana RPC (Helius/Triton). Falls back to public mainnet. */
  RPC_URL?: string;
  /** Fee-payer secret key: JSON byte array (64 bytes) as written by `solana-keygen`. */
  FEE_PAYER_KEY?: string;
  /** Privy app secret: lets the server read a user's linked wallets to verify wallet ownership (POST /api/me). */
  PRIVY_APP_SECRET?: string;
  /** Local end-to-end script only: "e2e" skips wallet-ownership checks, and only when PRIVY_APP_ID is "e2e_app". */
  INSECURE_SKIP_WALLET_CHECK?: string;
  /** Local mainnet fork only: "1" reads Phoenix accounts from the chain and sends Phoenix sign-up straight to the
   *  RPC (run surfpool with --skip-signature-verification: Phoenix's onboarder doesn't co-sign on a fork).
   *  Ignored unless RPC_URL is a localhost address. */
  PHOENIX_FORK?: string;
  /** "1" turns on the funding vault (fees in opens, checkpoints in closes, the crank). The program must be deployed. */
  VAULT_ENABLED?: string;
  /** Max sponsored transactions per user per hour (default 30). */
  SPONSOR_HOURLY_LIMIT?: string;
  /** Max sponsored transactions for the whole app per 24 hours (default 2000). Caps fee-payer spend. */
  SPONSOR_DAILY_LIMIT?: string;
  /** Crowd ideas a user may post per hour (default 10). */
  SOCIAL_HOURLY_LIMIT?: string;
  /** "1" lets users trade from an outside Wallet Standard wallet they link by signing a message (default off). */
  EXTERNAL_WALLETS?: string;
  ANTHROPIC_API_KEY?: string;
  /** Model for explanations (default claude-haiku-5-5 at low effort). */
  AI_MODEL?: string;
  /** Optional Cloudflare AI Gateway base URL for Anthropic. */
  AI_GATEWAY_URL?: string;
  /** Uncached explanation calls allowed per IP per hour (default 60). */
  AI_HOURLY_LIMIT?: string;
}
