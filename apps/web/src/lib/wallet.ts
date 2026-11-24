/** Adding and switching networks. Only wallets that are on the wrong chain need it. */
import { numberToHex, type EIP1193Provider } from "viem";
import { findCode } from "@earmark/sdk/chain";
import { explain } from "@earmark/sdk/earmark";
import { chain, RPC_URL } from "./config";

/** QDay runs three networks. Naming the one a wallet is on is more use than its number. */
const OTHER_NETWORKS: Record<number, string> = {
  44001: "QDay mainnet (44001), where tokens have real value",
  44003: "the old QDay testnet (44003)",
  440050: "a local fork (440050)",
  44005: "QDay Aevum (44005)",
  1: "Ethereum (1)",
};
export const networkLabel = (id: number) => OTHER_NETWORKS[id] ?? `chain ${id}`;

/**
 * Asks the wallet to allow this site's account on our chain. MetaMask keeps permissions per network, and a network
 * added by a site can start with no accounts: the site then looks connected, yet every signature is refused with
 * 4100 and nothing is shown (read in MetaMask 13.58.0). Granting the account together with the chain repairs that.
 */
export async function grantAccountOnChain(provider: EIP1193Provider): Promise<void> {
  const request = (permissions: object) => provider.request({ method: "wallet_requestPermissions", params: [permissions] } as never);
  const eth_accounts = {};
  try {
    await request({ eth_accounts, "endowment:permitted-chains": { caveats: [{ type: "restrictNetworkSwitching", value: [numberToHex(chain.id)] }] } });
  } catch (error) {
    if (findCode(error, 4001)) throw error;
    // Wallets without per-network permissions do not know the second entry.
    await request({ eth_accounts });
  }
}

/** A wallet's own error. Wallets often reject with a plain object instead of an Error. */
export function walletError(error: unknown): string {
  const { code, message } = (typeof error === "object" && error !== null ? error : {}) as { code?: number; message?: unknown };
  if (code === 4001) return "You cancelled the request in your wallet. Nothing changed.";
  if (code === -32002) return "Your wallet already has a request open. Open the wallet and answer it there.";
  if (error instanceof Error) return explain(error).slice(0, 200);
  return typeof message === "string" && message ? message.slice(0, 200) : "The wallet did not say what went wrong. Open it, close any pending request and try again.";
}

export const CHAIN_DETAILS = {
  chainName: chain.id === 44005 ? "QDay Aevum" : chain.name,
  chainId: chain.id,
  rpcUrl: RPC_URL,
  symbol: chain.nativeCurrency.symbol,
  explorer: chain.blockExplorers?.default.url,
};

/** Shown while the wallet asks a second time. Without it, the request looks like a repeat of the first. */
export const ACCOUNT_REQUEST = `Your wallet is asking to connect again, this time for your account on ${CHAIN_DETAILS.chainName}. It cannot move funds.`;

/** `onAccountRequest` is called just before the wallet is asked for the account on a network it has just added. */
export async function switchToChain(provider: EIP1193Provider, onAccountRequest?: () => void): Promise<void> {
  const chainId = numberToHex(chain.id);
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    const code = (error as { code?: number; data?: { originalError?: { code?: number } } }).code ?? 0;
    const inner = (error as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code === 4001) throw error; // the user said no
    if (code !== 4902 && inner !== 4902 && !/unrecognized|not added|unknown chain/i.test((error as Error).message ?? "")) throw error;
    await provider.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId, chainName: CHAIN_DETAILS.chainName, rpcUrls: [RPC_URL], nativeCurrency: chain.nativeCurrency, ...(CHAIN_DETAILS.explorer && { blockExplorerUrls: [CHAIN_DETAILS.explorer] }) }],
    });
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
    onAccountRequest?.();
    // The network is ready either way: if this is refused, the first signature asks again (useTx).
    await grantAccountOnChain(provider).catch((e: unknown) => console.warn("[wallet]", e));
  }
}
