/* Generates a typed @solana/kit client for Jupiter Perps from the Anchor IDL (via Codama). */
import { cpSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot } from "codama";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const idl = JSON.parse(readFileSync(here("../src/perpetuals.idl.json"), "utf8"));
// The legacy IDL has no address; set the program ID confirmed on chain (see NOTES.md).
idl.metadata = { ...(idl.metadata ?? {}), address: "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu" };
const codama = createFromRoot(rootNodeFromAnchor(idl));
const out = here("../.codama");
await codama.accept(renderVisitor(out, { formatCode: false, deleteFolderBeforeRendering: true }));
rmSync(here("../src/generated"), { recursive: true, force: true });
cpSync(`${out}/src/generated`, here("../src/generated"), { recursive: true });
rmSync(out, { recursive: true, force: true });
console.log("generated src/generated");
