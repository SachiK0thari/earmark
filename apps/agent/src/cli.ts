/**
 *   pnpm agent list
 *   pnpm agent scenario <name|all>            On Aevum, against the running merchant. Asks before sending.
 *   pnpm agent scenario <name|all> --fork     A throwaway local fork: no keys, no funds.
 *     --approve   approve the queued payment with the owner's key instead of waiting for the dashboard
 *     --yes       do not ask
 */
import { createInterface } from "node:readline/promises";
import { getAddress, isAddress } from "viem";
import { connect, txUrl } from "@earmark/sdk/chain";
import { earmarkDeployments, explain } from "@earmark/sdk/earmark";
import { loadSigner } from "@earmark/sdk/signer";
import { assertTusd8, formatTusd8 } from "@earmark/sdk/tusd8";
import { largestBudget, runScenario, SCENARIO_NAMES, SCENARIOS, type ScenarioContext, type ScenarioName, type TimelineEvent } from "./scenarios.ts";

const USAGE = `Usage:
  pnpm agent list
  pnpm agent scenario <${SCENARIO_NAMES.join("|")}|all> [--fork] [--approve] [--yes]`;

const argv = process.argv.slice(2).filter((a) => a !== "--");
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const [command, name, ...rest] = argv.filter((a) => !a.startsWith("--"));
const badFlag = [...flags].find((f) => !["--fork", "--approve", "--yes"].includes(f));

let onFork = false;
const print = (e: TimelineEvent) => {
  console.log(`  ${e.actor.padEnd(6)} ${e.text}`);
  if (e.transaction) console.log(`         ${onFork ? e.transaction : txUrl(e.transaction)}`);
};

try {
  await main();
} catch (error) {
  console.error(`\nFAILED: ${explain(error)}`);
  process.exitCode = 1;
}

async function main() {
  if (command === "list") {
    for (const n of SCENARIO_NAMES) console.log(`${n.padEnd(12)} ${SCENARIOS[n].shows}`);
    return;
  }
  const names = name === "all" ? SCENARIO_NAMES : SCENARIO_NAMES.filter((n) => n === name);
  if (command !== "scenario" || names.length === 0 || rest.length > 0 || badFlag) throw new Error(`${badFlag ? `Unknown option ${badFlag}\n` : ""}${USAGE}`);

  onFork = flags.has("--fork");
  if (onFork) {
    const { forkWorld } = await import("./fork.ts");
    const world = await forkWorld(print, (e) => console.error(`  merchant: ${explain(e)}`));
    try {
      await runAll(names, world.ctx);
    } finally {
      world.stop();
    }
    console.log("\nRehearsal on a local fork: nothing reached Aevum.");
    return;
  }
  const ctx = await liveContext();
  console.log(`\nWill open ${names.length === 1 ? "one envelope" : `${names.length} envelopes, one at a time`}, setting aside at most ${formatTusd8(largestBudget(names))} tUSD8 at once. Unspent budget returns when each closes.`);
  if (!flags.has("--yes")) await confirm();
  await runAll(names, ctx);
}

async function runAll(names: readonly ScenarioName[], ctx: ScenarioContext) {
  for (const n of names) {
    console.log(`\n${n}: ${SCENARIOS[n].shows}`);
    const s = await runScenario(n, ctx);
    console.log(`  Envelope ${s.envelopeId}: set aside ${formatTusd8(s.setAside)}, spent ${formatTusd8(s.spent)}, refused ${formatTusd8(s.refused)}, returned ${formatTusd8(s.returned)} tUSD8`);
  }
}

async function liveContext(): Promise<ScenarioContext> {
  const { client, chain } = await connect(process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info");
  await assertTusd8(client, chain.id);
  onFork = chain.id !== 44005;
  const payee = process.env.MERCHANT_PAYEE_ADDRESS?.trim();
  if (!payee || !isAddress(payee)) throw new Error("Missing MERCHANT_PAYEE_ADDRESS in .env");
  // One at a time, so the password is asked for once.
  const owner = await loadSigner("owner", { chainId: chain.id });
  const agent = await loadSigner("agent", { chainId: chain.id });
  const merchantUrl = process.env.MERCHANT_PUBLIC_URL || "http://localhost:4021";
  console.log(`Chain     ${chain.name} (${chain.id})\nOwner     ${owner.address}\nAgent     ${agent.address}\nMerchant  ${merchantUrl}`);
  return {
    client, chainId: chain.id, earmark: getAddress(process.env.EARMARK_ADDRESS?.trim() || earmarkDeployments[chain.id]!.address), owner, agent, merchantUrl, payee: getAddress(payee),
    autoApprove: flags.has("--approve"), onEvent: print,
  };
}

async function confirm() {
  if (!process.stdin.isTTY) throw new Error("Not a terminal: pass --yes to send transactions without asking");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("Continue? [y/N] ");
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error("Cancelled. Nothing was sent.");
}
