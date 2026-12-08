# Developer feedback for QDay

What we ran into while building Earmark on Aevum testnet (chain 44005), written so each item can be checked in a minute. **Every item was reproduced on 8 Dec 2026, about 16:30 UTC**, with read-only requests: `curl`, `cast` (Foundry) and a browser. Nothing here needs a key or funds.

Starter kit references are to `qday-io/aevum-starter-kit` at `e87bcff`, which was still the head of `main` on 8 Dec. Wiki references are to `qday-io/qday-wiki` at `eb3e0d6`.

Some of this was reported by other builders first. Their items come first, with credit, and are not claimed as ours.

## Contents

- [Reported first by other builders](#reported-first-by-other-builders)
- [Docs that disagree with each other](#docs-that-disagree-with-each-other) (items 1 to 5)
- [Links that lead to the wrong place](#links-that-lead-to-the-wrong-place) (items 6 to 8)
- [Chain behaviour worth documenting](#chain-behaviour-worth-documenting) (items 9 to 13)
- [Summary](#summary)

---

## Reported first by other builders

All open on the kit's issue tracker on 8 Dec. None has had a reply from a QDay account yet.

| Issue | Reported by | What it says | Our confirmation |
| --- | --- | --- | --- |
| [#2](https://github.com/qday-io/aevum-starter-kit/issues/2) "Faucet path without Discord or ETH-mainnet balance?" | aryandehdashti, 20 Nov | There is no way to get test tokens without Discord or a mainnet balance | Confirmed, see item 4. Builders in Discord report the Discord faucet out of funds since 3 Dec. The web faucet's tQDAY contract was refilled on 7 Dec (see item 5) |
| [#3](https://github.com/qday-io/aevum-starter-kit/issues/3) "Explorer verification works now; the explorer API also returns full event history in one call" | macjayz (SpendShield), 21 Nov | `forge verify-contract --verifier blockscout` works, though the kit says it does not; the explorer's log API has no block cap. Also reported that the RPC sometimes resets connections and a retry works | Confirmed: we verified Earmark with the kit's command. We add one detail in item 10: no block cap, but at most 1,000 results per call |
| [#4](https://github.com/qday-io/aevum-starter-kit/issues/4) "Bundler returns 403 to Python's urllib; gas comes from the priority fee alone; …" | DmitriyTopka, 22 Nov | Section 2: price gas from the priority fee, not the base fee, because the base fee is a few wei | Related to item 9 |
| [#5](https://github.com/qday-io/aevum-starter-kit/issues/5), [#6](https://github.com/qday-io/aevum-starter-kit/issues/6) | GimaCapital, 24 Nov | `parseEther` used for 6-decimal tUSD8; Hardhat 2 imports | Not checked by us |
| [PR #7](https://github.com/qday-io/aevum-starter-kit/pull/7) "docs: document Aevum contract verification and event history" | astrorehan, 30 Nov | Replaces the kit's "verification isn't working" lines, citing #3 | We will not open a duplicate. It does not touch the line in item 1 |

---

## Docs that disagree with each other

### 1. The kit's docs page says account abstraction is "on its way"; its FAQ says there is no supported bundler or paymaster

| | |
| --- | --- |
| Where | Kit `web/src/app/docs/page.tsx` line 99: "Gasless checkout (EIP-3009 + relayer) works today. Account abstraction is on its way to this kit." The same page, lines 465 to 466, and `README.md` line 295: "It isn't required for this challenge, and there's no officially supported bundler or paymaster … the team won't support or debug it." A third statement, in QDay's guide [How to accept stablecoin payments](https://qday.io/news/stablecoin-payments): "QDay's stablecoin paymaster is also live on Aevum Testnet for ERC-4337 smart-contract wallets" |
| Steps | `curl -s https://raw.githubusercontent.com/qday-io/aevum-starter-kit/main/web/src/app/docs/page.tsx \| grep -n "on its way\|no officially supported"`, or open `https://aevum-starter-kit.vercel.app/docs` |
| Expected | One statement of what is supported |
| Observed | Both sentences, on GitHub and on the live docs site |
| Why it matters | Builders choosing between their own policy contract and ERC-4337 get three answers. We chose our own contract because of the FAQ |
| Suggestion | Remove the "on its way" sentence, or replace it with the FAQ's wording. It is in this one file only; `README.md` does not have it |

### 2. A WebSocket endpoint is listed, but the handshake does not upgrade

| | |
| --- | --- |
| Where | [qday.io/build](https://qday.io/build): "WebSocket … wss://rpc-test.qday.info". Wiki `knowledge/technical/08-reference/01-json-rpc-api/index.md` lines 10 and 103 ("On WebSocket (`wss://…`) you can use `eth_subscribe`"). Starter Guide V4 PDF, page 2. The kit says the opposite: `README.md` line 76, "(HTTPS only, no WebSocket)" |
| Steps | `curl -s -i -N --http1.1 -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" https://rpc-test.qday.info` (and the same with `/ws`). Or in Node 22: `new WebSocket("wss://rpc-test.qday.info")` |
| Expected | `101 Switching Protocols` |
| Observed | `HTTP/1.1 200 OK` for `/` and `/ws`. Node's WebSocket fails with "Received network error or non-101 status code". Same result on 23 Nov |
| Suggestion | Remove the WebSocket line from the build page, the wiki and the guide until it works, or say it is planned |

### 3. `eip712Domain()` reverts on tUSD8

| | |
| --- | --- |
| Steps | `cast call 0x456569838f1d43009A91ebA4263147Afd7233483 "eip712Domain()" --rpc-url https://rpc-test.qday.info` |
| Expected | The ERC-5267 tuple, which wallets and libraries such as viem use to discover a token's signing domain |
| Observed | `execution reverted`. `DOMAIN_SEPARATOR()` returns `0x7838e6c4…cb658022`, which equals the separator computed from `{ name: "tUSD8", version: "2", chainId: 44005, verifyingContract: token }` |
| Why it matters | Code that discovers the domain fails. The name also differs by chain ("USD8" on 44001), so a hard-coded domain is easy to get wrong |
| Suggestion | Document the domain next to the token address. Earmark checks its computed separator against `DOMAIN_SEPARATOR()` at start-up |

### 4. The challenge FAQ says the faucet needs no ETH or stablecoins; the web faucet checks a mainnet balance

| | |
| --- | --- |
| Where | [qday.io/builder-challenge](https://qday.io/builder-challenge) FAQ, "Do I need to hold ETH or stablecoins to get test tokens?": "No. You can claim tQDAY and tUSD8 from the faucet without holding any ETH or stablecoins." |
| Steps | Open `https://faucet.qday.info/en`, or `curl -s https://faucet.qday.info/gasapi/info` |
| Expected | No mainnet balance needed |
| Observed | The page says "Recipient must hold ~0.0001 ETH, 1 USDT or 1 USDC on Ethereum mainnet", and its own FAQ asks "Why do I need mainnet funds to claim?". The API returns `"eligibility":{"enabled":true,"ethMinWei":"100000000000000","stableMinUnits":"1000000"}` |
| Also | The tUSD8 amount per claim (1 tUSD8, `dripAmount: "1000000"`) appears only on the faucet's button. It is not in the challenge page, the Starter Guide, the kit README or the wiki's faucet guide |
| Suggestion | Correct the FAQ, and state both faucets' amounts and conditions in one place. Overlaps with [#2](https://github.com/qday-io/aevum-starter-kit/issues/2) |

### 5. The official-links page lists an empty faucet contract; the live faucet uses others

| | |
| --- | --- |
| Where | [qday.io/official-links](https://qday.io/official-links): "QDayFaucet · Aevum · 44005 · `0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5`" |
| Steps | `cast balance 0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5 --ether --rpc-url https://rpc-test.qday.info` |
| Expected | The contract the faucet pays from |
| Observed | 0 tQDAY and 0 tUSD8. The web faucet's API names `0x33d19Bde2e1798c13808f17BfBa1780b28e4bACC` (9,760 tQDAY on 8 Dec, refilled with 10,000 on 7 Dec), and tUSD8 comes from `0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564`. Neither is on the official-links page |
| Suggestion | List the contracts the faucet actually uses, so builders can check whether it is funded before asking in Discord |

---

## Links that lead to the wrong place

### 6. The contracts reference linked from qday.io/build is a "page not found"

| | |
| --- | --- |
| Steps | On [qday.io/build](https://qday.io/build), follow the contracts reference card, or `curl -s https://wiki.qday.info/Knowledge/reference/contracts \| grep -o "404 · Page not found"` |
| Expected | A list of contract addresses |
| Observed | The wiki's "404 · Page not found" page, served with HTTP 200 (so link checkers miss it). The lower-case path is the same |

### 7. The Starter Guide's "Key Resources" explorer is the chain-44003 explorer

| | |
| --- | --- |
| Where | *Aevum Builder Challenge #1 Starter Guide*, V4, page 4, "4. Key Resources": "Block explorer https://explorer.qday.info/". Page 2 of the same guide correctly gives `https://explorer-test.qday.info/` |
| Steps | `curl -s https://explorer.qday.info/assets/envs.js \| grep NETWORK_ID` returns `"44003"`; the same on `explorer-test.qday.info` returns `"44005"` |
| Why it matters | A builder who checks their transaction on the Key Resources explorer finds nothing, because Aevum transactions appear only on `explorer-test.qday.info` |
| Suggestion | Use `explorer-test.qday.info` on page 4 |

### 8. The community site has no Aevum page, and its Testnet menu leads to chain 44003

| | |
| --- | --- |
| Steps | Open [community.qday.io/guide](https://community.qday.io/guide/) and its Testnet menu |
| Observed | No page mentions Aevum. Testnet → Explorer is `explorer.qday.info` (44003), Portal is `portal.qday.info`, and "QDay Faucet" leads to `fi.qday.info`, whose chain the page does not say. Source: `docs/.vitepress/config.mts` lines 25 and 34; last commit 18 Aug |
| Suggestion | Add Aevum, or label the menu "Origin testnet (44003)" |

---

## Chain behaviour worth documenting

### 9. QDay's articles say gas estimation "carries over unchanged"; the kit says to send legacy transactions

| | |
| --- | --- |
| Where | [Aevum testnet: getting started](https://qday.io/news/aevum-testnet-getting-started) (16 Oct): "Gas on Aevum follows the Ethereum EIP-1559 model (base fee plus priority fee), so existing gas estimation logic carries over unchanged." Kit `README.md` line 212: "The kit's scripts and relayer send legacy (type 0) transactions, the same as QDay's own faucet." |
| Steps | `cast gas-price`, `cast block latest --field baseFeePerGas` and `cast rpc eth_maxPriorityFeePerGas`, each with `--rpc-url https://rpc-test.qday.info` |
| Observed | Gas price 1 gwei, base fee 7 wei, priority fee about 1.2 gwei. So nearly the whole fee is the priority fee, and estimators that start from the base fee get it wrong. Every Earmark transaction is legacy at 1 gwei, and none has failed on price. See also [#4](https://github.com/qday-io/aevum-starter-kit/issues/4) section 2 |
| Suggestion | Say the same thing everywhere: "send legacy transactions at 1 gwei", or explain how to price EIP-1559 |

### 10. The explorer's log API has no block cap, but returns at most 1,000 results per call

| | |
| --- | --- |
| Steps | `curl -s 'https://explorer-test.qday.info/api?module=logs&action=getLogs&fromBlock=0&toBlock=latest&address=0x456569838f1d43009A91ebA4263147Afd7233483&topic0=0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'` |
| Observed | `status: 1` with exactly 1,000 results, ending well before the latest block, and nothing in the response to say it was cut short |
| Why it matters | Adds to [#3](https://github.com/qday-io/aevum-starter-kit/issues/3), credited above: "full event history in one call" holds only while there are fewer than 1,000 events. Callers must page by block range |

### 11. The RPC accepts at most 1,000 blocks per `eth_getLogs` call

| | |
| --- | --- |
| Steps | `eth_getLogs` over a 2,000-block range at `https://rpc-test.qday.info` |
| Observed | `{"code":-32000,"message":"block range too large, max range: 1000"}` |
| Suggestion | Put the limit on the JSON-RPC page. The kit's `getLogsChunked` already handles it, but the wiki does not mention it |

### 12. The `finalized` tag trails the head by about 80 minutes, in batches

| | |
| --- | --- |
| Steps | `cast block-number` and `cast block finalized --field number` at `https://rpc-test.qday.info`, then compare the two blocks' timestamps |
| Observed | 4,765 blocks behind, 4,834 seconds (81 minutes) on 8 Dec; 4,586 blocks (77 minutes) on 23 Nov. It moves in batches, not block by block. `zkevm_isBlockConsolidated` agrees with the tag exactly |
| Why it matters | QDay's stablecoin guide asks merchants to show "payment seen" and "payment final". Builders need to know "final" takes over an hour, so they do not wait on it in a checkout |
| Question | Which settlement step does `finalized` report: batch sequenced, verified, or committed to Abelian? |

### 13. Question: is the PQCVERIFY precompile at `0x1000` active on Aevum?

| | |
| --- | --- |
| Where | Wiki `knowledge/technical/04-developer-guide/07-precompiled-contracts/index.md` line 8: "They are not available on Aevum testnet yet." But QDay's node (`qday-cdk-erigon`, commit `58e4906`, "feat(vm): add PQC verify precompile at 0x1000") adds it, with `PqcVerifyGas = 15000` |
| Steps | `eth_estimateGas` for a call to `0x…1000` with data `0x00` returns 36,004; to `0x…1001` returns 21,004 |
| Observed | The 15,000 difference matches the node's gas constant, so something is metered at `0x1000`. A call returns `0x` without reverting. We did not test a valid signature, so we do not claim it works |
| Question | Is it live, and if so, what is the input format? If not, should calls to it revert? Earmark does not use it |

---

## Summary

| # | Item | Type | Credit |
| --- | --- | --- | --- |
| 1 | "Account abstraction is on its way" against "no supported bundler" | Docs conflict | Earmark |
| 2 | WebSocket listed, does not upgrade | Docs conflict | Earmark |
| 3 | `eip712Domain()` reverts on tUSD8 | Token behaviour | Earmark |
| 4 | Faucet needs a mainnet balance; FAQ says not | Docs conflict | Earmark; overlaps #2 (aryandehdashti) |
| 5 | Official faucet contract is empty; live faucet uses others | Docs conflict | Earmark |
| 6 | Contracts reference is a soft 404 | Broken link | Earmark |
| 7 | Starter Guide's explorer is chain 44003 | Wrong link | Earmark |
| 8 | Community site's Testnet menu is chain 44003 | Wrong link | Earmark |
| 9 | EIP-1559 "carries over" against "send legacy" | Docs conflict | Earmark; related #4 (DmitriyTopka) |
| 10 | Explorer logs: 1,000 results per call | Detail on #3 | macjayz first; detail by Earmark |
| 11 | RPC `eth_getLogs` limit of 1,000 blocks | Undocumented limit | Earmark |
| 12 | `finalized` lags about 80 minutes | Question | Earmark |
| 13 | PQCVERIFY at `0x1000` | Question | Earmark |
