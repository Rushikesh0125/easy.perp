/* Generates a typed @solana/kit client for the funding vault program from its Anchor IDL (via Codama).
   Refresh the IDL first: `anchor build` in onchain/, then copy target/idl/funding_vault.json to src/funding_vault.idl.json. */
import { cpSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot } from "codama";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const idl = JSON.parse(readFileSync(here("../src/funding_vault.idl.json"), "utf8"));
const codama = createFromRoot(rootNodeFromAnchor(idl));
const out = here("../.codama");
await codama.accept(renderVisitor(out, { formatCode: false, deleteFolderBeforeRendering: true }));
rmSync(here("../src/generated"), { recursive: true, force: true });
cpSync(`${out}/src/generated`, here("../src/generated"), { recursive: true });
rmSync(out, { recursive: true, force: true });
console.log("generated src/generated");
