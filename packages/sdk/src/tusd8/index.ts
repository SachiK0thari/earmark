// tUSD8 domain, EIP-3009 ABI and types adapted from qday-io/aevum-starter-kit
// packages/aevum/src/{contracts,eip3009}.ts @ e87bcff (MIT, PQA Labs).
import {
  domainSeparator,
  formatUnits,
  getAddress,
  isAddressEqual,
  parseAbi,
  parseSignature,
  parseUnits,
  toHex,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from "viem";

export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

export const tusd8Abi = parseAbi([
  "function name() view returns (string)",
  "function decimals() view returns (uint8)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

/** EIP-712 domain of the token. The name is "tUSD8" on Aevum and its fork; other chains differ. */
export function tusd8Domain(chainId: number, verifyingContract: Address = TUSD8_ADDRESS) {
  if (chainId !== 44005 && chainId !== 440050 && chainId !== 31337) {
    throw new Error(`No tUSD8 EIP-712 domain is known for chain ${chainId}`);
  }
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface DepositAuthorization {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

/** Typed data a wallet signs to let `to` (Earmark) pull `value` with no gas from the owner. */
export function receiveAuthorizationTypedData(chainId: number, token: Address, message: DepositAuthorization) {
  return { domain: tusd8Domain(chainId, token), types: receiveWithAuthorizationTypes, primaryType: "ReceiveWithAuthorization" as const, message };
}

const MAX_WINDOW_SECONDS = 3600;

/** A fresh authorization: valid at once (validAfter 0, so clock drift cannot reject it), at most one hour. */
export function depositAuthorization(from: Address, to: Address, value: bigint, seconds = 600): DepositAuthorization {
  if (seconds <= 0 || seconds > MAX_WINDOW_SECONDS) throw new Error("The authorization window must be within one hour");
  return {
    from,
    to,
    value,
    validAfter: 0n,
    validBefore: BigInt(Math.floor(Date.now() / 1000) + seconds),
    nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
  };
}

export async function signReceiveWithAuthorization(
  account: LocalAccount,
  chainId: number,
  authorization: DepositAuthorization,
  token: Address = TUSD8_ADDRESS,
): Promise<Hex> {
  if (!isAddressEqual(account.address, authorization.from)) throw new Error("Only `from` can sign this authorization");
  return account.signTypedData(receiveAuthorizationTypedData(chainId, token, authorization));
}

/**
 * A gasless transfer between wallets: `from` signs, anyone submits. Unlike `receiveWithAuthorization`, any
 * caller may submit it, so a contract must never use it to credit a deposit.
 */
export async function signTransferWithAuthorization(
  account: LocalAccount,
  chainId: number,
  authorization: DepositAuthorization,
  token: Address = TUSD8_ADDRESS,
): Promise<Hex> {
  if (!isAddressEqual(account.address, authorization.from)) throw new Error("Only `from` can sign this authorization");
  return account.signTypedData({
    domain: tusd8Domain(chainId, token),
    types: { TransferWithAuthorization: receiveWithAuthorizationTypes.ReceiveWithAuthorization },
    primaryType: "TransferWithAuthorization",
    message: authorization,
  });
}

/** Splits a 65-byte signature into the v, r, s the token expects. */
export function splitSignature(signature: Hex): { v: number; r: Hex; s: Hex } {
  const { v, r, s, yParity } = parseSignature(signature);
  return { v: v !== undefined ? Number(v) : 27 + yParity, r, s };
}

export const parseTusd8 = (amount: string): bigint => {
  if (!/^\d+(\.\d{1,6})?$/.test(amount)) throw new Error(`"${amount}" is not a tUSD8 amount (at most 6 decimals)`);
  return parseUnits(amount, TUSD8_DECIMALS);
};
export const formatTusd8 = (amount: bigint): string => formatUnits(amount, TUSD8_DECIMALS);

/** Start-up check: right chain, token deployed, 6 decimals, and our domain matches the token's. Throws otherwise. */
export async function assertTusd8(client: PublicClient, chainId: number, token: Address = TUSD8_ADDRESS): Promise<void> {
  const actual = await client.getChainId();
  if (actual !== chainId) throw new Error(`The RPC is on chain ${actual}, not ${chainId}`);
  if (!(await client.getCode({ address: token }))) throw new Error(`No contract at the token address ${token}`);
  const [decimals, separator] = await Promise.all([
    client.readContract({ address: token, abi: tusd8Abi, functionName: "decimals" }),
    client.readContract({ address: token, abi: tusd8Abi, functionName: "DOMAIN_SEPARATOR" }),
  ]);
  if (decimals !== TUSD8_DECIMALS) throw new Error(`Token ${token} has ${decimals} decimals, not ${TUSD8_DECIMALS}`);
  if (separator !== domainSeparator({ domain: tusd8Domain(chainId, getAddress(token)) })) {
    throw new Error(`Token ${token} uses a different EIP-712 domain: signatures would be rejected`);
  }
}
