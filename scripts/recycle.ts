/**
 * Sends the merchant payee's tUSD8 back to the owner, so test funds never run out.
 * The payee signs an EIP-3009 transfer and the owner submits it: the payee needs no gas.
 *
 *   pnpm recycle         Asks before sending.
 *   pnpm recycle --yes
 */
import { createInterface } from "node:readline/promises";
import { encodeFunctionData, isAddressEqual } from "viem";
import { connect, sendAndWait, txUrl } from "@earmark/sdk/chain";
import { explain } from "@earmark/sdk/earmark";
import { loadSigner } from "@earmark/sdk/signer";
import { assertTusd8, depositAuthorization, formatTusd8, signTransferWithAuthorization, splitSignature, TUSD8_ADDRESS, tusd8Abi } from "@earmark/sdk/tusd8";

const args = process.argv.slice(2);
for (const a of args) if (a !== "--yes") throw new Error(`Unknown option ${a}`);

try {
  await main();
} catch (error) {
  console.error(`FAILED: ${explain(error)}`);
  process.exitCode = 1;
}

async function main() {
  const { client, chain } = await connect(process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info");
  await assertTusd8(client, chain.id);
  const payee = await loadSigner("merchant_payee", { chainId: chain.id });
  const owner = await loadSigner("owner", { chainId: chain.id });
  const expected = process.env.MERCHANT_PAYEE_ADDRESS?.trim();
  if (expected && !isAddressEqual(payee.address, expected as `0x${string}`)) throw new Error("The payee keystore is not MERCHANT_PAYEE_ADDRESS");

  const value = await client.readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "balanceOf", args: [payee.address] });
  if (value === 0n) return console.log(`${payee.address} holds no tUSD8. Nothing to do.`);
  console.log(`${formatTusd8(value)} tUSD8 from ${payee.address} to ${owner.address} on ${chain.name}`);
  if (!args.includes("--yes")) {
    if (!process.stdin.isTTY) throw new Error("Not a terminal: pass --yes to send without asking");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Continue? [y/N] ");
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) return console.log("Cancelled. Nothing was sent.");
  }

  const a = depositAuthorization(payee.address, owner.address, value);
  const { v, r, s } = splitSignature(await signTransferWithAuthorization(payee, chain.id, a));
  const call = { abi: tusd8Abi, functionName: "transferWithAuthorization", args: [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, v, r, s] } as const;
  await client.simulateContract({ ...call, address: TUSD8_ADDRESS, account: owner });
  const receipt = await sendAndWait({ client, account: owner, to: TUSD8_ADDRESS, data: encodeFunctionData(call) });
  console.log(`Done: ${chain.id === 44005 ? txUrl(receipt.transactionHash) : receipt.transactionHash}`);
}
