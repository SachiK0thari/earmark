"use client";
import { useState } from "react";
import { useAccount, useConnect, useDisconnect, type Connector } from "wagmi";
import { explain } from "@earmark/sdk/earmark";
import { AddressLink, Button, Notice } from "../ui";

/** One button per wallet the browser announces (EIP-6963), or the single injected one. */
export function ConnectWallet() {
  const { connectors, connectAsync, isPending } = useConnect();
  const [error, setError] = useState<string>();
  const announced = connectors.filter((c) => c.id !== "injected");
  const list: readonly Connector[] = announced.length > 0 ? announced : connectors;

  async function connect(connector: Connector) {
    setError(undefined);
    try {
      await connectAsync({ connector });
    } catch (e) {
      const text = explain(e);
      setError(/provider not found/i.test(text) ? "No wallet answered. Unlock your wallet extension and reload." : text);
    }
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-2">
        {list.map((c) => (
          <Button key={c.uid} disabled={isPending} onClick={() => connect(c)}>
            {/* The icon is a data: URI supplied by the wallet's own announcement. */}
            {c.icon?.startsWith("data:image/") && <img src={c.icon.trim()} alt="" className="size-5 rounded" />}
            {c.id === "injected" ? "Connect wallet" : `Connect ${c.name}`}
          </Button>
        ))}
      </div>
      {isPending && <p role="status" className="mt-2 text-[15px] text-soft">Confirm in your wallet…</p>}
      {error && <Notice tone="bad" className="mt-3">{error}</Notice>}
    </div>
  );
}

export function Account() {
  const { address } = useAccount();
  const { disconnect } = useDisconnect();
  if (!address) return null;
  return (
    <span className="inline-flex items-center gap-3 rounded-full border border-line bg-card px-4 py-1.5 text-[14px]">
      <AddressLink address={address} />
      <button type="button" className="text-soft hover:text-ink" onClick={() => disconnect()}>Disconnect</button>
    </span>
  );
}
