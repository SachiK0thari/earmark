/** Agent keys made in this browser, for trying an envelope. A key holds nothing, and dies with its envelope. */
import { isHex, size, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

const slot = (address: Address) => `earmark:agent:${address.toLowerCase()}`;

/** Makes a key and keeps it for this tab only: never sent anywhere, gone when the tab closes. */
export function createAgentKey(): { address: Address; key: Hex } {
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  try {
    sessionStorage.setItem(slot(address), key);
  } catch {
    // Storage can be blocked. The key is still shown once.
  }
  return { address, key };
}

export function agentFor(address: Address): PrivateKeyAccount | undefined {
  try {
    const key = sessionStorage.getItem(slot(address));
    return key && isHex(key) && size(key) === 32 ? privateKeyToAccount(key) : undefined;
  } catch {
    return undefined;
  }
}

export function agentKeyFor(address: Address): Hex | undefined {
  try {
    return (sessionStorage.getItem(slot(address)) as Hex | null) ?? undefined;
  } catch {
    return undefined;
  }
}
