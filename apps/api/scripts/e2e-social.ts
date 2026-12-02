/* Local end-to-end check of the Crowd API (/api/social/*) against a running test Worker.
   Mints Privy-shaped tokens for two fresh users with the throwaway e2e key, then posts, lists, takes and reads the
   leaderboard. The Worker must run with PRIVY_APP_ID=e2e_app and the matching verification key (`.e2e/e2e.env`).
   Usage: tsx scripts/e2e-social.ts <port> <auth.json> */
import { readFileSync } from "node:fs";
import { importJWK, SignJWT } from "jose";

const port = process.argv[2] ?? "8788";
const { jwk } = JSON.parse(readFileSync(process.argv[3] ?? ".e2e/auth.json", "utf8"));
const base = `http://127.0.0.1:${port}/api`;
const key = await importJWK(jwk, "ES256");
const tokenFor = (sub: string) =>
  new SignJWT({ sid: "e2e" })
    .setProtectedHeader({ alg: "ES256" })
    .setIssuer("privy.io")
    .setAudience("e2e_app")
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);

const run = Date.now();
const A = await tokenFor(`did:privy:social-a-${run}`);
const B = await tokenFor(`did:privy:social-b-${run}`);
const call = async (path: string, token?: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: (await r.json()) as any };
};

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` → ${JSON.stringify(detail)}`}`);
};

const shape = [
  { t: 0, r: 1 },
  { t: 1, r: 0.995 },
  { t: 4, r: 1.03 },
];

const meA = await call("/social/me", A);
check("handle is assigned", meA.status === 200 && /^[a-z]+\d+$/.test(meA.body.handle), meA);
const meA2 = await call("/social/me", A);
check("handle is stable", meA2.body.handle === meA.body.handle, meA2);

check("posting needs sign-in", (await call("/social/ideas", undefined, { sym: "SOL", dir: "up", shape })).status === 401);
const bad = await call("/social/ideas", A, { sym: "SOL", dir: "down", shape });
check("wrong-direction shape refused", bad.status === 400 && /wrong side/.test(bad.body.error), bad);

const posted = await call("/social/ideas", A, { sym: "SOL", dir: "up", shape, p0: 1 });
const idea = posted.body.idea;
check("idea posted", posted.status === 201 && idea?.sym === "SOL" && idea.mine === true, posted);
check("server sets the posted price (ignores the client's)", idea?.p0 > 10, idea?.p0);
check("idea carries the handle", idea?.handle === meA.body.handle, idea);

const anon = await call("/social/ideas");
const seen = anon.body.ideas?.find((i: any) => i.id === idea?.id);
check("public feed lists it", anon.status === 200 && !!seen && seen.mine === false && seen.took === false, seen);
check("market filter", (await call("/social/ideas?sym=ETH")).body.ideas.every((i: any) => i.sym === "ETH"));
check("unknown market filter refused", (await call("/social/ideas?sym=DOGE")).status === 400);

const take1 = await call(`/social/ideas/${idea?.id}/take`, B, {});
const take2 = await call(`/social/ideas/${idea?.id}/take`, B, {});
check("take counts once per user", take1.body.takes === 1 && take2.body.takes === 1, [take1, take2]);
const own = await call(`/social/ideas/${idea?.id}/take`, A, {});
check("can't take your own idea", own.status === 400, own);
check("unknown idea is 404", (await call("/social/ideas/ID-nope/take", B, {})).status === 404);
const asB = (await call("/social/ideas", B)).body.ideas.find((i: any) => i.id === idea?.id);
check("feed shows took for B", asB?.took === true && asB.takes === 1, asB);

const lb = await call("/social/leaderboard?scope=week", A);
check(
  "leaderboard answers with the viewer's row",
  lb.status === 200 && Array.isArray(lb.body.rows) && lb.body.me?.me === true && lb.body.me.trades === 0 && lb.body.ends > Date.now(),
  lb.body,
);
const lbAll = await call("/social/leaderboard?scope=all");
check("all-time board is public", lbAll.status === 200 && lbAll.body.me === null && lbAll.body.ends === null, lbAll.body);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
