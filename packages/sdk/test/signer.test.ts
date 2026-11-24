import { createCipheriv, scryptSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concat, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { decryptKeystore, loadSigner } from "../src/signer/index.ts";

// Written by `cast wallet import` (Foundry 1.10.0) for the throwaway key below.
const FIXTURE = readFileSync(new URL("fixture.keystore.json", import.meta.url), "utf8");
const KEY = keccak256("0x01");

/** Encrypts the way `cast wallet import` does (n 8192, r 8, p 1). */
function encrypt(key: Hex, password: string): string {
  const salt = "aa".repeat(32);
  const iv = "bb".repeat(16);
  const dk = scryptSync(password, Buffer.from(salt, "hex"), 32, { N: 8192, r: 8, p: 1 });
  const cipher = createCipheriv("aes-128-ctr", dk.subarray(0, 16), Buffer.from(iv, "hex"));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(key.slice(2), "hex")), cipher.final()]);
  const mac = keccak256(concat([dk.subarray(16), ciphertext])).slice(2);
  return JSON.stringify({ version: 3, id: "x", crypto: { cipher: "aes-128-ctr", cipherparams: { iv }, ciphertext: ciphertext.toString("hex"), kdf: "scrypt", kdfparams: { dklen: 32, n: 8192, r: 8, p: 1, salt }, mac } });
}

const ANVIL0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

describe("keystores", () => {
  it("decrypts what cast writes", () => expect(decryptKeystore(FIXTURE, "testpassword")).toBe(KEY));
  it("refuses a wrong password without echoing it", () => {
    expect(() => decryptKeystore(encrypt(KEY, "right"), "wr0ng-secret")).toThrow(/^Wrong keystore password$/);
  });
  it("refuses other formats", () => {
    expect(() => decryptKeystore(FIXTURE.replace('"scrypt"', '"pbkdf2"'), "testpassword")).toThrow(/Unsupported/);
  });
});

describe("loadSigner", () => {
  const dir = mkdtempSync(join(tmpdir(), "earmark-keystore-"));
  writeFileSync(join(dir, "k-agent"), encrypt(KEY, "pw"));
  const base = { chainId: 44005, keystoreDir: dir, password: async () => "pw" };

  it("loads a role's keystore", async () => {
    const signer = await loadSigner("agent", { ...base, env: { AGENT_ACCOUNT: "k-agent" } });
    expect(signer.address).toBe(privateKeyToAccount(KEY).address);
  });
  it("loads a keystore passed as a host secret, and never echoes a malformed one", async () => {
    const signer = await loadSigner("demo_owner", { ...base, env: { DEMO_OWNER_KEYSTORE: encrypt(KEY, "pw"), DEMO_OWNER_ACCOUNT: "absent" } });
    expect(signer.address).toBe(privateKeyToAccount(KEY).address);
    await expect(loadSigner("demo_owner", { ...base, env: { DEMO_OWNER_KEYSTORE: KEY } })).rejects.toThrow(/^(The keystore is not valid JSON|Unsupported keystore format)$/);
  });
  it("uses a plaintext key on a local chain only", async () => {
    const env = { OWNER_PRIVATE_KEY: KEY };
    expect((await loadSigner("owner", { ...base, env, chainId: 440050 })).address).toBe(privateKeyToAccount(KEY).address);
    await expect(loadSigner("owner", { ...base, env })).rejects.toThrow(/only accepted on a local fork/);
    expect((await loadSigner("owner", { ...base, env: { ...env, ALLOW_PLAINTEXT_KEYS: "1" } })).address).toBeTruthy();
  });
  it("prefers the keystore to a plaintext key on a real network", async () => {
    const signer = await loadSigner("agent", { ...base, env: { AGENT_ACCOUNT: "k-agent", AGENT_PRIVATE_KEY: ANVIL0 } });
    expect(signer.address).toBe(privateKeyToAccount(KEY).address);
  });
  it("refuses anvil keys on a real network", async () => {
    const env = { OWNER_PRIVATE_KEY: ANVIL0, ALLOW_PLAINTEXT_KEYS: "1" };
    await expect(loadSigner("owner", { ...base, env })).rejects.toThrow(/well-known anvil account/);
    await expect(loadSigner("owner", { ...base, env, chainId: 440050 })).resolves.toBeTruthy();
  });
  it("refuses a keystore name that is a path, and never prints a bad key", async () => {
    await expect(loadSigner("agent", { ...base, env: { AGENT_ACCOUNT: "../x" } })).rejects.toThrow(/not a keystore name/);
    await expect(loadSigner("owner", { ...base, chainId: 440050, env: { OWNER_PRIVATE_KEY: "0xsecret" } })).rejects.toThrow(/^OWNER_PRIVATE_KEY is not a 32-byte private key$/);
    await expect(loadSigner("owner", { ...base, env: {} })).rejects.toThrow(/set OWNER_ACCOUNT/);
  });
});
