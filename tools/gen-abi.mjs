// Writes packages/sdk/src/earmark/abi.ts from forge's build output, so the SDK's ABI cannot drift.
// Usage: node tools/gen-abi.mjs [--check]   (run `make build` first)
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const target = new URL("packages/sdk/src/earmark/abi.ts", root);
const { abi } = JSON.parse(readFileSync(new URL("contracts/out/Earmark.sol/Earmark.json", root), "utf8"));
const strip = ({ internalType, ...p }) => (p.components ? { ...p, components: p.components.map(strip) } : p);
const clean = abi.map((e) => ({
  ...e,
  ...(e.inputs && { inputs: e.inputs.map(strip) }),
  ...(e.outputs && { outputs: e.outputs.map(strip) }),
}));
const source =
  "// Generated from contracts/src/Earmark.sol by tools/gen-abi.mjs. Do not edit.\n" +
  `export const earmarkAbi = [\n${clean.map((e) => `  ${JSON.stringify(e)},`).join("\n")}\n] as const;\n`;

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== source) {
    console.error("packages/sdk/src/earmark/abi.ts is stale: run `node tools/gen-abi.mjs`");
    process.exit(1);
  }
  console.log("ABI is up to date");
} else {
  writeFileSync(target, source);
  console.log(`wrote ${clean.length} ABI entries`);
}
