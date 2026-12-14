/* Funding vault on the LOCAL fork for the web app (Earn tab and covered trades). No real funds.
   Needs: Surfpool on :8899 and the vault program deployed there (see onchain/README.md). Uses the throwaway admin and
   staker keys in apps/api/.e2e/ (made by e2e:vault:setup). Safe to rerun: it only initializes what is missing.
     1. airdrops SOL to the admin and staker
     2. initializes the vault (fee 2 bps, stakers 70%) and the SOL / ETH / BTC markets (cap 30%/yr)
     3. stakes $10,000 from the staker the first time, so trades have coverage to draw on
   Usage: tsx scripts/fork-vault.ts
   On the test-network VM (apps/fork) it runs bundled after every fork start, with VAULT_KEYS_DIR (admin.json,
   staker.json) and VAULT_SO (the built program): a fresh fork has no vault, so it installs the program first. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CUSTODY } from "@easyperp/jupiter";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  type Instruction,
  type KeyPairSigner,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  depositIx,
  fetchMaybeStake,
  fetchMaybeVault,
  fetchVault,
  findStakePda,
  findVaultPda,
  getInitializeInstructionAsync,
  getSetMarketInstructionAsync,
  USDC_MINT,
  usdcAta,
  VAULT_MARKETS,
  VAULT_PROGRAM,
} from "@easyperp/vault";

const E2E = process.env.VAULT_KEYS_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".e2e");
const RPC_URL = process.env.E2E_RPC ?? "http://127.0.0.1:8899";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC_URL)) throw new Error(`refusing to run against ${RPC_URL}: local fork only`);
const rpc = createSolanaRpc(RPC_URL);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cheat(method: string, params: unknown[]) {
  const r = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = (await r.json()) as { error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
}
async function confirm(sig: string) {
  for (let i = 0; i < 60; i++) {
    const st = (await rpc.getSignatureStatuses([sig as never]).send()).value[0];
    if (st?.err) throw new Error(`transaction failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error(`not confirmed: ${sig}`);
}
async function send(ixs: Instruction[], feePayer: KeyPairSigner) {
  const { value: bh } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const b64 = getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(msg));
  const sim = await rpc.simulateTransaction(b64, { encoding: "base64", sigVerify: true }).send();
  if (sim.value.err)
    throw new Error(
      `simulation failed: ${JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? String(v) : v))}\n${(sim.value.logs ?? []).join("\n")}`,
    );
  await confirm(await rpc.sendTransaction(b64, { encoding: "base64", skipPreflight: true }).send());
}

const key = (n: string) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(join(E2E, `${n}.json`), "utf8"))));
const [admin, staker] = await Promise.all([key("admin"), key("staker")]);

/** Puts the built program on the fork as an upgradeable-loader program (program + program data accounts). */
async function installProgram(so: Buffer) {
  const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
  const enc = getAddressEncoder();
  const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [enc.encode(VAULT_PROGRAM)] });
  // ProgramData: tag 3, deploy slot, no upgrade authority, then the ELF.  Program: tag 2, its program data address.
  const pd = Buffer.concat([Buffer.from([3, 0, 0, 0]), Buffer.alloc(8), Buffer.from([0]), Buffer.alloc(32), so]);
  const prog = Buffer.concat([Buffer.from([2, 0, 0, 0]), Buffer.from(enc.encode(programData))]);
  await cheat("surfnet_setAccount", [programData, { lamports: 5_000_000_000, data: pd.toString("hex"), owner: LOADER, executable: false }]);
  await cheat("surfnet_setAccount", [VAULT_PROGRAM, { lamports: 1_141_440, data: prog.toString("hex"), owner: LOADER, executable: true }]);
  console.log(`installed the vault program ${VAULT_PROGRAM}`);
}
if (!(await rpc.getAccountInfo(VAULT_PROGRAM).send()).value && process.env.VAULT_SO)
  await installProgram(readFileSync(process.env.VAULT_SO));
if (!(await rpc.getAccountInfo(VAULT_PROGRAM).send()).value)
  throw new Error(`vault program ${VAULT_PROGRAM} is not deployed on ${RPC_URL}; deploy it first (onchain/README.md)`);

for (const k of [admin, staker])
  if ((await rpc.getBalance(k.address).send()).value < 1_000_000_000n)
    await confirm(await rpc.requestAirdrop(k.address, lamports(5_000_000_000n)).send());

const [vaultAddr] = await findVaultPda();
if (!(await fetchMaybeVault(rpc, vaultAddr)).exists) {
  await cheat("surfnet_setTokenAccount", [admin.address, USDC_MINT, { amount: 0 }]); // the treasury's token account
  await send(
    [
      await getInitializeInstructionAsync({
        admin,
        treasury: await usdcAta(admin.address),
        p: {
          paramSetter: admin.address,
          pauser: admin.address,
          feeBps: 2,
          stakerShareBps: 7000,
          epochCapBps: 500,
          maxTotalAssets: 1_000_000_000_000n,
          maxPositionUsd: 100_000_000_000n,
        },
      }),
    ],
    admin,
  );
  for (const sym of ["SOL", "ETH", "BTC"] as const)
    await send(
      [
        await getSetMarketInstructionAsync({
          admin,
          id: VAULT_MARKETS[sym],
          custody: CUSTODY[sym],
          capBps: 3000,
          maxCoveredUsd: 1_000_000_000_000n,
          paused: false,
        }),
      ],
      admin,
    );
  console.log("vault and markets initialized");
} else console.log("vault already initialized");

const [stakeAddr] = await findStakePda({ staker: staker.address });
if (!(await fetchMaybeStake(rpc, stakeAddr)).exists) {
  await cheat("surfnet_setTokenAccount", [staker.address, USDC_MINT, { amount: 10_000_000_000 }]);
  await send([await depositIx({ staker, assets: 10_000_000_000n })], staker);
  console.log("staked $10,000 from the test staker");
}
const v = (await fetchVault(rpc, vaultAddr)).data;
console.log(`vault ${vaultAddr}: $${(Number(v.totalAssets) / 1e6).toFixed(2)} staked, fee ${v.feeBps} bps`);
