/** Spike: does the Phoenix SDK run inside workerd? Reads market data and builds (never sends) a limit order. */
import { Side, createPhoenixClient } from "@ellipsis-labs/rise";
import { address } from "@solana/kit";

export default {
  async fetch(req: Request, env: { RPC_URL: string }): Promise<Response> {
    const t0 = Date.now();
    const steps: Record<string, unknown> = {};
    try {
      const client = createPhoenixClient({ rpcUrl: env.RPC_URL, ws: false });
      const stats = await client.api.markets().getLatestMarketStats("SOL");
      steps.mark = (stats as unknown as { mark_price: number }).mark_price;
      await client.exchange.ready();
      steps.exchangeReady = true;
      const authority = address(new URL(req.url).searchParams.get("authority") ?? "BJsbrDPdpxvzP35TYJ7gmrcumqxVSqwDeEb4Gg3aV4Ax");
      const packet = await client.orderPackets.buildLimitOrderPacket({
        symbol: "SOL", side: Side.Bid, priceUsd: (Number(steps.mark) * 0.9).toFixed(2), baseUnits: "0.1",
      });
      const ix = await client.ixs.buildPlaceLimitOrder({ authority, symbol: "SOL", orderPacket: packet } as never);
      steps.limitIx = { program: ix.programAddress, accounts: ix.accounts?.length, dataBytes: ix.data?.length };
      const reg = await client.api.exchange().buildRegisterIxs({ traderAuthority: "11111111111111111111111111111112", txFeePayer: authority });
      steps.registerIxs = reg.instructions.length;
      return Response.json({ ok: true, ms: Date.now() - t0, steps });
    } catch (e) {
      return Response.json({ ok: false, ms: Date.now() - t0, steps, error: String((e as Error)?.stack ?? e) }, { status: 500 });
    }
  },
};
