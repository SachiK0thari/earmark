/**
 * Runs the web app locally.
 *
 *   pnpm web           Aevum, against the merchant at MERCHANT_PUBLIC_URL. Asks for the keystore password, which the
 *                      live demo and the gasless relayer need; press Enter without one to run read-only.
 *   pnpm web --fork    A throwaway fork with its own merchant and funds: no keys, nothing reaches Aevum.
 *     --start          serve the production build (run `pnpm --filter @earmark/web build` first; Aevum only)
 *     --port <n>       default 3000
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { promptPassword } from "@earmark/sdk/signer";

const args = process.argv.slice(2);
const portAt = args.indexOf("--port");
const port = portAt >= 0 ? args[portAt + 1]! : "3000";
const known = new Set(["--fork", "--start", "--port", port]);
for (const a of args) if (!known.has(a)) throw new Error(`Unknown option ${a}`);
const onFork = args.includes("--fork");
if (onFork && args.includes("--start")) throw new Error("--start serves a build made for Aevum, so it cannot use a fork");

let stop = () => {};
const env: NodeJS.ProcessEnv = { ...process.env };
if (onFork) {
  const { forkWorld } = await import("../apps/agent/src/fork.ts");
  const world = await forkWorld(() => {}, (e) => console.error("merchant:", e instanceof Error ? e.message.split("\n")[0] : e));
  stop = world.stop;
  const relayerKey = generatePrivateKey();
  const walletKey = generatePrivateKey();
  const wallet = privateKeyToAccount(walletKey).address;
  await world.rpc("anvil_setBalance", privateKeyToAccount(relayerKey).address, "0xde0b6b3a7640000");
  await world.rpc("anvil_setBalance", wallet, "0xde0b6b3a7640000");
  await world.rpc("anvil_dealERC20", wallet, TUSD8_ADDRESS, "0x4c4b40");
  for (const k of Object.keys(env)) if (/_(ACCOUNT|KEYSTORE|PRIVATE_KEY|PASSWORD)$/.test(k) || k === "WEB_DB") delete env[k];
  Object.assign(env, {
    NEXT_PUBLIC_CHAIN_ID: "440050", NEXT_PUBLIC_RPC_URL: world.rpcUrl, MERCHANT_PUBLIC_URL: world.ctx.merchantUrl, MERCHANT_PAYEE_ADDRESS: world.ctx.payee,
    DEMO_OWNER_PRIVATE_KEY: world.ownerKey, RELAYER_PRIVATE_KEY: relayerKey, DEMO_DAILY_TUSD8: "4",
  });
  console.log(`Fork      ${world.rpcUrl} (chain 440050)\nMerchant  ${world.ctx.merchantUrl}\nTest wallet ${wallet}, key ${walletKey} (exists on this fork only, 1 tQDAY and 5 tUSD8)`);
} else if (!env.KEYSTORE_PASSWORD && process.stdin.isTTY) {
  const password = await promptPassword("Keystore password (Enter for read-only): ");
  if (password) env.KEYSTORE_PASSWORD = password;
}
if (!onFork) {
  if (env.KEYSTORE_PASSWORD) env.DEMO_OWNER_ACCOUNT ||= env.OWNER_ACCOUNT;
  else for (const k of ["DEMO_OWNER_ACCOUNT", "DEMO_OWNER_KEYSTORE", "RELAYER_ACCOUNT", "RELAYER_KEYSTORE"]) delete env[k];
}

const cwd = fileURLToPath(new URL("../apps/web", import.meta.url));
// The dev cache holds inlined chain settings, and reloads forever if they change underneath it.
const marker = join(cwd, ".next", "earmark-chain");
const chainId = env.NEXT_PUBLIC_CHAIN_ID ?? "44005";
if (!args.includes("--start")) {
  if (existsSync(marker) ? readFileSync(marker, "utf8") !== chainId : existsSync(join(cwd, ".next", "dev"))) rmSync(join(cwd, ".next", "dev"), { recursive: true, force: true });
  mkdirSync(join(cwd, ".next"), { recursive: true });
  writeFileSync(marker, chainId);
}
if (args.includes("--start")) Object.assign(env, { PORT: port, WEB_DB: env.WEB_DB || join(cwd, "data", "web-44005.db") });
const child = spawn("pnpm", args.includes("--start") ? ["start"] : ["exec", "next", "dev", "-p", port], { cwd, env, stdio: "inherit" });
child.on("exit", (code) => {
  stop();
  process.exit(code ?? 0);
});
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => child.kill(s));
