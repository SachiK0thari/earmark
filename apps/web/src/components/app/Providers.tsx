"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { createConfig, http, injected, WagmiProvider } from "wagmi";
import { chain, RPC_URL } from "@/lib/config";

// Browser wallets only (MetaMask, Rabby and any other extension), found by EIP-6963. No third-party relay is involved.
const config = createConfig({
  chains: [chain],
  connectors: [injected()],
  transports: { [chain.id]: http(RPC_URL, { retryCount: 4, retryDelay: 400, timeout: 20_000 }) },
  batch: { multicall: true },
  pollingInterval: 2_000,
  ssr: true,
});

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
