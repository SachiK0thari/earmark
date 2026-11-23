/** Starts a throwaway anvil fork of Aevum on chain 440050. Reads the public RPC, spends nothing. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createPublicClient, http } from "viem";

export interface Fork {
  url: string;
  stop: () => void;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const address = s.address();
      s.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no free port"))));
    });
  });

export async function startFork(rpcUrl = process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info"): Promise<Fork> {
  const port = await freePort();
  const env = { ...process.env, PATH: `${process.env.PATH}${delimiter}${join(homedir(), ".foundry", "bin")}` };
  const child = spawn("anvil", ["--fork-url", rpcUrl, "--chain-id", "440050", "--port", String(port), "--hardfork", "shanghai", "--silent"], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  let failed: Error | undefined;
  child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d).slice(-2_000)));
  child.once("error", (e) => (failed = new Error(`could not start anvil (is Foundry installed?): ${e.message}`)));
  child.once("exit", (code) => (failed ??= new Error(`anvil exited with ${code}: ${stderr}`)));
  const stop = () => void child.kill();
  process.once("exit", stop);

  const url = `http://127.0.0.1:${port}`;
  const client = createPublicClient({ transport: http(url, { retryCount: 0 }) });
  for (let i = 0; i < 120; i++) {
    if (failed) throw failed;
    if ((await client.getChainId().catch(() => 0)) === 440050) return { url, stop };
    await new Promise((r) => setTimeout(r, 250));
  }
  stop();
  throw new Error(`anvil did not start: ${stderr}`);
}
