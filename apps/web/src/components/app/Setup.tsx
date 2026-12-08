"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useAccount } from "wagmi";
import { formatEther, type EIP1193Provider } from "viem";
import { formatTusd8, TUSD8_ADDRESS, TUSD8_DECIMALS } from "@earmark/sdk/tusd8";
import { chain, EARMARK } from "@/lib/config";
import { ACCOUNT_REQUEST, CHAIN_DETAILS, networkLabel, switchToChain, walletError } from "@/lib/wallet";
import { AddressLink, Button, Card, cx, External, Notice } from "../ui";
import { Account, ConnectWallet } from "./Connect";
import type { useOwner } from "./useOwner";

type Owner = ReturnType<typeof useOwner>;
export const isReady = (o: Owner) => Boolean(o.isConnected && o.onChain && o.state?.hasContract && o.state.gas > 0n && o.state.wallet + o.state.free > 0n);

/** Five ticks from nothing to ready. It folds away once they are all there. */
export function Setup({ owner, hideWhenReady }: { owner: Owner; hideWhenReady?: boolean }) {
  const { connector } = useAccount();
  const [hasWallet, setHasWallet] = useState<boolean>();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [askingAccount, setAskingAccount] = useState(false);
  const s = owner.state;

  useEffect(() => {
    if ("ethereum" in window) return setHasWallet(true);
    // Wallets that only announce themselves (EIP-6963).
    let found = false;
    const on = () => {
      found = true;
      setHasWallet(true);
    };
    window.addEventListener("eip6963:announceProvider", on);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const t = setTimeout(() => !found && setHasWallet(false), 800);
    return () => {
      clearTimeout(t);
      window.removeEventListener("eip6963:announceProvider", on);
    };
  }, []);

  const act = async (work: (provider: EIP1193Provider) => Promise<unknown>) => {
    setError(undefined);
    setAsking(true);
    try {
      if (!connector) throw new Error("Connect your wallet first.");
      await work((await connector.getProvider()) as EIP1193Provider);
    } catch (e) {
      console.warn("[wallet]", e);
      setError(walletError(e));
    } finally {
      setAsking(false);
      setAskingAccount(false);
    }
  };
  // A request answered in the wallet itself makes an old complaint stale.
  useEffect(() => setError(undefined), [owner.walletChainId]);

  if (owner.restoring && !owner.isConnected) return <Card className="p-6 text-soft">Looking for your wallet…</Card>;

  // The wallet is on the network before it has been asked for the account, so stay open until that is answered.
  if (isReady(owner) && !askingAccount) {
    if (hideWhenReady) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[15px] text-soft">
          Ready on {CHAIN_DETAILS.chainName}. Gas <span className="num">{Number(formatEther(s!.gas)).toFixed(4)}</span> {CHAIN_DETAILS.symbol}
        </p>
        <Account />
      </div>
    );
  }

  const noFunds = s && s.hasContract && s.wallet + s.free === 0n;
  return (
    <Card className="overflow-hidden">
      <div className="airmail h-2.5" aria-hidden />
      <div className="p-5 sm:p-8">
        <h2 className="text-2xl font-bold tracking-tight">Get ready</h2>
        <p className="mt-1 text-soft">Five checks. Test money only.</p>
        <ol className="mt-6 flex flex-col gap-5">
          <Step done={owner.isConnected} current title="A browser wallet">
            {!owner.isConnected && (
              <>
                {hasWallet === false ? (
                  <Notice tone="warn" className="mt-2">No wallet found in this browser. Install one, such as <External href="https://metamask.io/download">MetaMask</External> or <External href="https://rabby.io">Rabby</External>, then reload this page. If you have one, check that it is switched on for this browser profile. The <Link className="link" href="/demo">live demo</Link> needs no wallet.</Notice>
                ) : (
                  <ConnectWallet />
                )}
              </>
            )}
            {owner.isConnected && owner.address && <p className="mt-1"><Account /></p>}
          </Step>

          <Step done={owner.isConnected && owner.onChain} current={owner.isConnected} title={`Your wallet is on ${CHAIN_DETAILS.chainName}`}>
            {owner.isConnected && !owner.onChain && (
              <>
                <Notice tone="warn" className="mt-2">
                  You are on {networkLabel(owner.walletChainId ?? 0)}. Earmark runs on {CHAIN_DETAILS.chainName}, chain {chain.id}.
                </Notice>
                <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg bg-tint p-4 text-[14px]">
                  <dt className="text-soft">Network</dt><dd>{CHAIN_DETAILS.chainName}</dd>
                  <dt className="text-soft">Chain ID</dt><dd className="num">{chain.id}</dd>
                  <dt className="text-soft">RPC</dt><dd className="num break-all">{CHAIN_DETAILS.rpcUrl}</dd>
                  <dt className="text-soft">Symbol</dt><dd>{CHAIN_DETAILS.symbol}</dd>
                  {CHAIN_DETAILS.explorer && <><dt className="text-soft">Explorer</dt><dd className="num break-all">{CHAIN_DETAILS.explorer}</dd></>}
                </dl>
                <p className="mt-2 text-[14px] text-soft">Your wallet may show only some of these. Check that what it shows is the same before you accept.</p>
                <Button className="mt-3" disabled={asking} onClick={() => act((p) => switchToChain(p, () => setAskingAccount(true)))}>{asking ? "Confirm in your wallet…" : "Add and switch network"}</Button>
                {error && <Notice tone="bad" className="mt-3">{error}</Notice>}
              </>
            )}
          </Step>

          {askingAccount && <li><Notice>{ACCOUNT_REQUEST}</Notice></li>}

          <Step done={Boolean(s && s.gas > 0n)} current={owner.isConnected} title={`Some ${CHAIN_DETAILS.symbol} for gas`}>
            {s && (s.gas > 0n ? <p className="text-[15px] text-soft">You have <span className="num">{Number(formatEther(s.gas)).toFixed(4)}</span></p> : owner.address && <Faucets address={owner.address} />)}
          </Step>

          <Step done={Boolean(s && s.wallet + s.free > 0n)} current={owner.isConnected} title="Some tUSD8 to put in an envelope">
            {s && !noFunds && s.hasContract && <p className="text-[15px] text-soft">You have <span className="num">{formatTusd8(s.wallet + s.free)}</span></p>}
            {noFunds && s.gas > 0n && owner.address && <Faucets address={owner.address} />}
            {owner.isConnected && owner.onChain && (
              <Button
                kind="plain"
                className="mt-2 !py-1.5"
                disabled={asking}
                onClick={() => act((p) => p.request({ method: "wallet_watchAsset", params: { type: "ERC20", options: { address: TUSD8_ADDRESS, symbol: "tUSD8", decimals: TUSD8_DECIMALS } } } as never))}
              >
                + Add tUSD8 to the wallet
              </Button>
            )}
          </Step>

          <Step done={Boolean(s?.hasContract)} current={owner.isConnected} title="The Earmark contract is there">
            <p className="text-[15px] text-soft"><AddressLink address={EARMARK} full /></p>
            {s && !s.hasContract && <Notice tone="bad" className="mt-2">This chain has no Earmark contract at that address.</Notice>}
          </Step>
        </ol>
        {owner.failed && <Notice tone="bad" className="mt-5">The chain did not answer. Trying again…</Notice>}
        {error && owner.onChain && <Notice tone="bad" className="mt-5">{error}</Notice>}
      </div>
    </Card>
  );
}

function Step({ done, current, title, children }: { done: boolean; current: boolean; title: string; children?: ReactNode }) {
  return (
    <li className={cx("grid grid-cols-[1.75rem_1fr] gap-x-3", !done && !current && "opacity-50")}>
      <span className={cx("mt-0.5 grid size-6 place-items-center rounded-full text-[13px] font-bold", done ? "bg-green text-on-accent" : "border-2 border-line")} aria-hidden>{done ? "✓" : ""}</span>
      <div className="min-w-0">
        <p className="font-semibold">
          {title} <span className="sr-only">{done ? "(done)" : "(to do)"}</span>
        </p>
        {children}
      </div>
    </li>
  );
}

function Faucets({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const command = `/faucet ${address}`;
  return (
    <div className="mt-2 rounded-lg bg-tint p-4 text-[15px]">
      <p>
        <strong>QDay Discord, #faucet:</strong> 1 tQDAY and 5 tUSD8, once per account. You need to be a verified member of <External href="https://discord.gg/bYPhjmrSfK">the server</External>.
      </p>
      <p className="mt-1 text-[14px] text-soft">Builders have reported this faucet empty since 3 Dec. If it does not pay, try the web faucet below, or watch the <Link className="link" href="/demo">live demo</Link>, which needs no tokens.</p>
      <p className="mt-2 flex flex-wrap items-center gap-2">
        <code className="num break-all rounded bg-card px-2 py-1 text-[13px]">{command}</code>
        <Button
          kind="plain"
          className="!px-3 !py-1 !text-[14px]"
          onClick={async () => {
            await navigator.clipboard.writeText(command).then(() => setCopied(true), () => setCopied(false));
            setTimeout(() => setCopied(false), 2_000);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </p>
      <p className="mt-3">
        <strong>Web faucet:</strong> <External href="https://faucet.qday.info/en">faucet.qday.info</External> gives 5 tQDAY, and 1 tUSD8 on its other tab, every 24 hours. It asks for a small balance on Ethereum mainnet: about 0.0001 ETH, or 1 USDT or USDC for the tUSD8 tab.
      </p>
    </div>
  );
}
