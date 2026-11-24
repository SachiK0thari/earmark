/** Node only: loads signing keys from Foundry's encrypted keystores. Never logs key material. */
import { createDecipheriv, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { concat, isHex, keccak256, size, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { assertUsable, isLocalChain } from "../chain/index.ts";

export type Role = "owner" | "agent" | "facilitator" | "relayer" | "deployer" | "merchant_payee" | "demo_owner";

interface KeystoreV3 {
  version: number;
  address?: string;
  crypto: {
    cipher: string;
    cipherparams: { iv: string };
    ciphertext: string;
    kdf: string;
    kdfparams: { dklen: number; n: number; r: number; p: number; salt: string };
    mac: string;
  };
}

/** Decrypts a Web3 Secret Storage v3 keystore (scrypt + AES-128-CTR, what `cast wallet import` writes). */
export function decryptKeystore(json: string, password: string): Hex {
  let parsed: KeystoreV3;
  try {
    parsed = JSON.parse(json) as KeystoreV3;
  } catch {
    // The parser's own message quotes its input.
    throw new Error("The keystore is not valid JSON");
  }
  const { version, crypto: c } = parsed;
  if (version !== 3 || c?.kdf !== "scrypt" || c.cipher !== "aes-128-ctr") throw new Error("Unsupported keystore format");
  const { n, r, p, dklen, salt } = c.kdfparams;
  if (n > 2 ** 20 || dklen !== 32) throw new Error("Unsupported keystore parameters");
  const key = scryptSync(password, Buffer.from(salt, "hex"), dklen, { N: n, r, p, maxmem: 256 * r * (n + p) });
  const ciphertext = Buffer.from(c.ciphertext, "hex");
  const mac = Buffer.from(keccak256(concat([key.subarray(16, 32), ciphertext])).slice(2), "hex");
  const expected = Buffer.from(c.mac.replace(/^0x/, ""), "hex");
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) throw new Error("Wrong keystore password");
  const decipher = createDecipheriv("aes-128-ctr", key.subarray(0, 16), Buffer.from(c.cipherparams.iv, "hex"));
  return `0x${Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("hex")}`;
}

/** Asks for a password on the terminal without echoing it. */
export async function promptPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("No terminal to ask for the keystore password: set KEYSTORE_PASSWORD");
  process.stderr.write(question);
  const muted = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  try {
    return await new Promise((resolve, reject) => {
      rl.once("SIGINT", () => reject(new Error("Cancelled")));
      rl.question("", resolve);
    });
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

export interface LoadSignerOptions {
  chainId: number;
  env?: Record<string, string | undefined>;
  keystoreDir?: string;
  /** Returns the keystore password. Default: KEYSTORE_PASSWORD, else a prompt (asked once per process). */
  password?: () => Promise<string>;
}

let cachedPassword: Promise<string> | undefined;

function keyFrom(raw: string, label: string): Hex {
  const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!isHex(key) || size(key) !== 32) throw new Error(`${label} is not a 32-byte private key`);
  return key;
}

function readKeystore(name: string, prefix: string, dir = join(homedir(), ".foundry", "keystores")): string {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`${prefix}_ACCOUNT is not a keystore name`);
  const path = join(dir, name);
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`No keystore at ${path}: run scripts/import-keys.sh or set ${prefix}_ACCOUNT`);
  }
}

/**
 * The signer for a role: the encrypted keystore in `<ROLE>_KEYSTORE` (its JSON, for hosts with secrets but no disk),
 * or the one named by `<ROLE>_ACCOUNT`, or `<ROLE>_PRIVATE_KEY` on a local chain
 * (or with ALLOW_PLAINTEXT_KEYS=1, for CI). anvil's public keys are refused off local chains.
 */
export async function loadSigner(role: Role, options: LoadSignerOptions): Promise<PrivateKeyAccount> {
  const env = options.env ?? process.env;
  const prefix = role.toUpperCase();
  const local = isLocalChain(options.chainId);
  const plaintext = env[`${prefix}_PRIVATE_KEY`]?.trim();
  const name = env[`${prefix}_ACCOUNT`]?.trim();
  const inline = env[`${prefix}_KEYSTORE`]?.trim() || undefined;

  let key: Hex;
  if (plaintext && (local || env.ALLOW_PLAINTEXT_KEYS === "1")) {
    key = keyFrom(plaintext, `${prefix}_PRIVATE_KEY`);
  } else if (inline || name) {
    const json = inline ?? readKeystore(name!, prefix, options.keystoreDir);
    const ask = options.password ?? (() => (cachedPassword ??= env.KEYSTORE_PASSWORD ? Promise.resolve(env.KEYSTORE_PASSWORD) : promptPassword("Keystore password: ")));
    key = keyFrom(decryptKeystore(json, await ask()), `The ${role} keystore`);
  } else if (plaintext) {
    throw new Error(`${prefix}_PRIVATE_KEY is only accepted on a local fork. Import it into a keystore and set ${prefix}_ACCOUNT`);
  } else {
    throw new Error(`No key for ${role}: set ${prefix}_ACCOUNT to a Foundry keystore name`);
  }

  const account = privateKeyToAccount(key);
  assertUsable(account.address, options.chainId);
  return account;
}
