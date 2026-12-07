import { describe, expect, it } from "vitest";
import { aprFrom } from "../src/earn";
import { coverageView, registerDecision, simErrorCode } from "../src/vault";

describe("simErrorCode (crank simulation failures)", () => {
  it("uses the Anchor error name when the program logged one", () =>
    expect(simErrorCode(["Program log: AnchorError occurred. Error Code: MarketFull. Error Number: 6019."], { InstructionError: [0, { Custom: 6019n }] })).toBe(
      "MarketFull",
    ));
  it("serializes bigint fields in the RPC error instead of throwing", () => {
    expect(simErrorCode(["Allocate: account already in use"], { InstructionError: [0n, { Custom: 0n }] })).toBe('{"InstructionError":[0,{"Custom":0}]}');
    expect(simErrorCode(null, { InsufficientFundsForRent: { account_index: 0n } })).toBe('{"InsufficientFundsForRent":{"account_index":0}}');
  });
  it("keeps u64 values past 2^53 exact as strings", () =>
    expect(simErrorCode([], { Custom: 18_446_744_073_709_551_615n })).toBe('{"Custom":"18446744073709551615"}'));
  it("passes plain string errors through", () => expect(simErrorCode([], "BlockhashNotFound")).toBe('"BlockhashNotFound"'));
});

const open = 1_800_000_000;

describe("coverageView", () => {
  it("is active inside the 24h window, with its end time", () =>
    expect(coverageView({ cov_state: "registered", cov_open_time: open }, open + 3600)).toEqual({ state: "active", endsAt: open + 86_400 }));
  it("is settling once the window is over but not yet paid", () =>
    expect(coverageView({ cov_state: "registered", cov_open_time: open }, open + 86_400)).toEqual({ state: "settling" }));
  it("shows what was paid back", () => expect(coverageView({ cov_state: "settled", cov_paid: 0.42 }, open)).toEqual({ state: "paid", paid: 0.42 }));
  it("explains why a trade wasn't covered", () => {
    expect(coverageView({ cov_state: "none", cov_error: "MarketFull" }, open)).toMatchObject({ state: "none", reason: expect.stringContaining("full") });
    expect(coverageView({ cov_state: "none", cov_error: "already in use" }, open)).toMatchObject({ reason: expect.stringContaining("already covered") });
  });
  it("is absent for trades without an app fee", () => expect(coverageView({ cov_state: null }, open)).toBeNull());
});

describe("aprFrom (Earn yield estimate)", () => {
  const now = 1_800_000_000;
  it("annualises the share-price change since the oldest snapshot of the last 7 days", () => {
    const r = aprFrom([{ ts: now - 7 * 86_400, price: 1 }, { ts: now - 86_400, price: 1.0015 }], now, 1.002);
    expect(r?.days).toBeCloseTo(7);
    expect(r?.apr).toBeCloseTo(0.002 * (365 / 7), 6);
  });
  it("needs at least a day of history", () => expect(aprFrom([{ ts: now - 3600, price: 1 }], now, 1.001)).toBeNull());
  it("ignores snapshots older than 7 days", () => {
    const r = aprFrom([{ ts: now - 30 * 86_400, price: 0.5 }, { ts: now - 2 * 86_400, price: 1 }], now, 1.001);
    expect(r?.days).toBeCloseTo(2);
  });
});

describe("registerDecision", () => {
  const submitted = 1_000_000;
  it("registers on success", () => {
    expect(registerDecision({ ok: true }, submitted + 5, submitted)).toEqual({ kind: "registered" });
  });
  it("retries a retryable failure while the fee receipt is still valid", () => {
    expect(registerDecision({ ok: false, retry: true, error: "rpc down" }, submitted + 60, submitted)).toEqual({
      kind: "retry",
      error: "rpc down",
    });
  });
  it("gives up a minute before the receipt expires, so the fee can be refunded", () => {
    expect(registerDecision({ ok: false, retry: true, error: "rpc down" }, submitted + 15 * 60 - 60, submitted).kind).toBe(
      "give_up",
    );
  });
  it("gives up at once on a failure that won't clear", () => {
    expect(registerDecision({ ok: false, retry: false, error: "no fee receipt" }, submitted + 5, submitted)).toEqual({
      kind: "give_up",
      error: "no fee receipt",
    });
  });
});
