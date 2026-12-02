import { type Address, address } from "@solana/kit";

/** Jupiter Perps program and JLP pool (mainnet only). Confirmed on chain 2026-11-20, see NOTES.md. */
export const PERPS_PROGRAM = address("PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu");
export const EVENT_AUTHORITY = address("37hJBDnntwqhGbK7L6M1bLyvccj4u55CCUiLPdYkiqBN");
export const JLP_POOL = address("5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq");
export const DOVES_PROGRAM = address("DoVEsk76QybCEHQGzkvYPWLQu9gzNoZZZt3TPiL597e");

export const CUSTODY = {
  SOL: address("7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz"),
  ETH: address("AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn"),
  BTC: address("5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm"),
  USDC: address("G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa"),
  USDT: address("4vkNeXiYEUizLdrpdPS1eC2mccyM4NUPRtERrk6ZETkk"),
} as const satisfies Record<string, Address>;
export type CustodySym = keyof typeof CUSTODY;
export const MARKETS = ["SOL", "ETH", "BTC"] as const;
/** Token mints of the JLP market custodies (SOL, wormhole ETH, wormhole BTC), for price lookups without RPC. */
export const MARKET_MINTS = {
  SOL: address("So11111111111111111111111111111111111111112"),
  ETH: address("7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"),
  BTC: address("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"),
} as const;
export type MarketSym = (typeof MARKETS)[number];

export const USD_DECIMALS = 6;
export const BPS = 10_000n;
export const RATE_POWER = 1_000_000_000n;
export const DEBT_POWER = RATE_POWER;
export const HOURS_PER_YEAR = 24n * 365n;
