# Decisions and Phase 0 results

Each entry records what was checked, the result and the decision it leads to. Dates are UTC.

## Event facts (kickoff message, 23 Nov 2026)

- Submission deadline: **11 Dec 2026, 08:00 UTC** (16:00 HKT). Plan target: submit 10 Dec.
- Prizes: $1,500 USDT total ($800 / $500 / $200).
- **Build Fresh:** all project code and contract deployments must happen after the kickoff message. Judges check GitHub commit logs and on-chain timestamps. This repo's first commit and first deployment are both after kickoff.
- Single source of truth: *Aevum Builder Challenge #1 Starter Guide – V4.pdf*. **Not yet read**; see Open items.
- Demo video: 2 to 3 minutes.

## Toolchain

| Item | Pinned | Note |
| --- | --- | --- |
| Foundry | forge/cast/anvil 1.10.0 (`083e229`, 2026-11-19) | Installed 23 Nov via foundryup. `cast wallet new --json` returns `{data:[{address,private_key}]}` in this version |
| solc | 0.8.24, `evm_version = "shanghai"`, optimizer 200 runs | Same as the kit |
| forge-std | v1.9.6 (`3b20d60d`) | Same commit as the kit |
| OpenZeppelin Contracts | **v5.0.2** (`dbb6104c`) | The kit pins v5.1.0, the first release with `*Transient` contracts (TSTORE). 5.0.2 contains none, so the Shanghai hazard is removed by construction |
| Starter kit reference | `qday-io/aevum-starter-kit` @ `e87bcff` (20 Nov) | No newer commits on 23 Nov. Cloned into `starter-kit/`, gitignored |

## Chain checks (23 Nov, `cast` against `https://rpc-test.qday.info`)

| Check | Expected | Result |
| --- | --- | --- |
| `eth_chainId` | 44005 | 44005 ✅ |
| tUSD8 has code | yes | 1,496 bytes (proxy) ✅ |
| `decimals()` | 6 | 6 ✅ |
| `name()` | "tUSD8" | "tUSD8" ✅ |
| `version()` | "2" | "2" ✅ |
| Computed domain separator = `DOMAIN_SEPARATOR()` | equal | `0x7838e6c4…cb658022` both ✅ |
| `eip712Domain()` | reverts | reverts ✅ |
| Permit2 (`0x0000…22D473…BA3`) | no code | 0 bytes ✅ |
| Multicall3 (`0xcA11…CA11`) | code | 3,808 bytes ✅ |
| `paused()` | exists | `false` ✅ |
| `isBlacklisted(address)` | exists | `false` for a test address ✅ |
| `eth_gasPrice` | 1 gwei | 1,000,000,000 ✅ |

## tUSD8 fork probes (`contracts/test/fork/Tusd8Probe.t.sol`, 6/6 pass, nothing spent)

- Domain test and `receiveWithAuthorization` into a contract, ported from the kit's `AevumFork.t.sol` (attributed). `deal()` works on the real token.
- `transferWithAuthorization` submitted by a third-party relayer works.
- **ERC-1271: accepted.** The `transferWithAuthorization(..., bytes signature)` overload exists and calls `isValidSignature` on a contract `from`. tUSD8 behaves as FiatToken v2.2. The design does not depend on this, but contract wallets can pay.
- Exact revert strings of the real token (for the SDK's `explain()` and refusal reasons):

| Case | Revert string |
| --- | --- |
| Wrong signer | `FiatTokenV2: invalid signature` |
| Expired authorization | `FiatTokenV2: authorization is expired` |
| Insufficient balance | `ERC20: transfer amount exceeds balance` |
| Nonce reused | `FiatTokenV2: authorization is used or canceled` |
| `receiveWithAuthorization` called by someone other than `to` | `FiatTokenV2: caller must be the payee` |

The kit's regexes (`/invalid signature/i`, `/expired/i`, `/exceeds balance|insufficient/i`) match these. Add `/used or canceled/i` and `/caller must be the payee/i`.

## Finality probes (23 Nov, ~11:15 local)

- `finalized` tag trailed head by **4,586 blocks / 4,646 s (≈77 min)**, then 4,815 blocks a few minutes later with `finalized` unchanged. It advances in batches. The plan's "about 82 minutes" is consistent.
- `safe` = `finalized`.
- **`zkevm_isBlockConsolidated` is answered by the public RPC** and flips exactly at the `finalized` block (true at F, false at F+1). It is equivalent to `blockNumber <= finalized`. **Decision:** `isFinalized()` uses the `finalized` tag (one call covers many blocks); `zkevm_isBlockConsolidated` is an optional cross-check only.
- `zkevm_isBlockVirtualized` is true for blocks beyond `finalized` and false near head. An intermediate "batched to L1" state could be shown as "sequenced → virtualized → final", but only if QDay confirms the meaning. Not planned.
- WebSocket: not re-probed; ground rule 4 (no WebSocket) stands.
- Block time measured ≈1.01 s (4,586 blocks in 4,646 s).

## Shanghai smoke test

- `contracts/src/phase0/Smoke.sol` (throwaway, constructor takes the tUSD8 address to match the verify command) builds with the pinned settings. `tools/check-shanghai.mjs` (copied from the kit, attributed): "2 bytecode blobs checked: Shanghai-safe".
- Rehearsed on a local anvil fork (chain 440050): `forge create --legacy`, `cast send --legacy ping()` → status 1, tx type 0, `pings() = 1`.
- **Deployed to Aevum testnet 23 Nov 2026, 19:35:07 UTC** (user approved), from the owner wallet:
  - Address: [`0xf39348Af17c1243519aa39E8b3cBD58cD639BA73`](https://explorer-test.qday.info/address/0xf39348Af17c1243519aa39E8b3cBD58cD639BA73)
  - Deploy tx [`0x7ac8a3b0…b1f983fec8`](https://explorer-test.qday.info/tx/0x7ac8a3b0c8c9e04177412a8f5f8772453f6328c0b8a968e4a03d84b1f983fec8), block 3,943,053, 128,623 gas
  - `ping()` tx [`0x9498f839…b6267573f`](https://explorer-test.qday.info/tx/0x9498f839b808c5eac400beed7d1ad77ef776421ed84c1822e1bb4f1b6267573f), block 3,943,065, legacy type 0, status 1; `pings() = 1`, `token() = tUSD8`
  - **Verified on Blockscout** with the §4 command: "Pass - Verified". The explorer reports solc v0.8.24, EVM shanghai, 200 optimizer runs.
  - Total cost ≈ 0.00017 tQDAY; owner wallet holds 0.99983 tQDAY.
- Faucet (23 Nov, 11:27 local): 1 tQDAY ([tx](https://explorer-test.qday.info/tx/0x2583d2a3c97c0ed0859c53538f560992958289a6ee7bccaaa315b840b0edfc67)) + 5 tUSD8 ([tx](https://explorer-test.qday.info/tx/0x179030b300f5b364655093ec580e69c85880507d93ca77414a0ded5057f97c99)) to the owner, block 3,942,590.

## Explorer

- Blockscout `module=logs&action=getLogs` over `fromBlock=0` to `latest` for tUSD8 `Transfer` returned status 1 with **1,000 results** spanning blocks 642,077 to 2,139,260. **No block cap, but results are capped at 1,000 per call**, so callers must page by block range. (Block-cap concern from a participant in the kit's issue #3, credited.) The design does not depend on it.

## Starter kit reuse inventory (plan §9.0)

All named exports still exist at `e87bcff`: `aevumTestnet`, `aevumFork`, `AEVUM_FORK_CHAIN_ID`, `txUrl`, `addressUrl`, `getLogsChunked`, `tusd8Domain`, `eip3009Abi`, `receiveWithAuthorizationTypes`, `authorizationWindow`, `isAnvilAccount`, `explain`, the relay route's `POST`, `useWatchAsset`.

## Wallets (testnet only, generated locally 23 Nov, keys in `.env` only)

| Role | Address | Needs |
| --- | --- | --- |
| Owner (also deployer) | `0x067a8388c9db5F25B184350DC9B92832a947cA82` | Faucet: 1 tQDAY + 5 tUSD8 |
| Agent | `0x129Cba196e45C5244D8ce121A0643c64014C728E` | Nothing, by design |
| Merchant payee | `0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF` | Nothing |
| Merchant facilitator | `0xB07e4218548DD00CC56eDE21e923be41fF5B775c` | tQDAY, sent from the owner |
| Relayer | `0xe678904C8C46602b9e3CC396edb3d2479beAddB6` | tQDAY, sent from the owner |

Deployer = owner, because the faucet pays once per person; at 1 gwei, 1 tQDAY covers thousands of transactions.

## x402 spike (23 Nov, `@x402/core` 2.32.0 and `@x402/evm` 2.32.0, published 20 Nov; spec repo `x402-foundation/x402` @ `b711fa9`)

Both versions meet the plan's floor (core ≥ 2.27.0, clients ≥ 2.23.0). `@x402/evm` depends on `viem ^2.48.11` (the kit pins 2.57.12, so that is compatible) and `zod ^4`.

- **Custom network: no allowlist in v2.** `Network` is any `"${string}:${string}"`; the stock EVM schemes register as `eip155:*`. The only gate is that the facilitator must list `eip155:44005` in `getSupported()`, or the resource server throws "Facilitator does not support…".
- **Custom asset: there is no registry API.** Price with an explicit `AssetAmount { asset, amount: "<atomic>", extra: { name: "tUSD8", version: "2" } }`, or use `registerMoneyParser`. **Gotcha:** the client's default `SpendControls` refuse non-default assets, so a client must pass `allowedAssets: [{ network: "eip155:44005", asset: tUSD8, maxAmountPerPayment }]`.
- **In-process verify and settle: yes.** `x402Facilitator` (`register`/`verify`/`settle`/`getSupported`) runs locally, and `x402ResourceServer` accepts any `FacilitatorClient`. A 3-line adapter is needed because `getSupported()` is sync and the interface expects a Promise. `x402HTTPResourceServer.processHTTPRequest`/`processSettlement` drive the HTTP flow. `PendingSettlementStore` and the spec's `settlement_pending` cover our timeout case. The `payment-identifier` extension is a ready-made idempotency key.
- **ERC-7710: not implemented.** `AssetTransferMethod = "eip3009" | "permit2"`; there is no `7710`/`redeemDelegations` code in either package. It exists only in `scheme_exact_evm.md` §3.
- **Wire format (v2):** headers `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE` and `PAYMENT-RESPONSE`, each base64 JSON (`PaymentRequired`, `PaymentPayload`, `SettleResponse`). Encoders live in `@x402/core/http`.
- **Extension points:** custom `SchemeNetworkServer`, `SchemeNetworkFacilitator` and `SchemeNetworkClient` registered per network. Hooks: `onBeforeVerify`, `onAfterSettle` and `enrichSettlementResponse`.
- **Risk (verified in `@x402/evm` source):** the stock `exact` client does `extra?.assetTransferMethod ?? "eip3009"` and special-cases only `"permit2"`. A stock client shown `exact` + `earmark-intent` would sign a plain `transferWithAuthorization` from its own wallet, outside any envelope. Only the default spend controls stand in the way.

## Competitor: `aryandehdashti/x402-aevum` (read only, nothing run; single commit `4721add`, 20 Nov)

- x402 **v1-style**: `x402Version: 1`, `X-PAYMENT`/`X-PAYMENT-RESPONSE`, custom `eip3009-gate` scheme with non-standard fields. CAIP-2 `eip155:44005`. Self-facilitating, does not use the x402 SDK. A demo app, not a package. MIT is declared, but there is no LICENSE file. 6 forge tests and e2e scripts. Not yet deployed.
- Has: an order bound to the EIP-3009 nonce, an on-chain `Receipt` with `resourceHash`, and a running `spentOf(payer)` total (not a limit).
- Lacks: budgets or caps, refusal receipts, idempotent retry (a retry after a timeout reverts `AlreadySettled` and the resource is never served), simulation before send, and rate limits.
- **Do not claim as unique:** self-facilitated x402 on Aevum, `eip155:44005` naming, on-chain payment receipts, order-bound EIP-3009 nonces, a per-payer spend ledger, or signed offers and receipts in general (x402 has an `offer-and-receipt` extension).
- **What Earmark can claim:** x402 **v2** on `@x402/core` types, a reusable packaged server and client module, idempotent settlement, per-task on-chain envelopes (caps, expiry, payee scope, refund at close), on-chain refusal receipts, agent-signed quote binding, and facilitator safety rails.

## Settlement method: decided 23 Nov

- **x402 v2 wire format, our own scheme named `earmark`** (not `exact`), with the agent signing an EIP-712 intent that our in-process facilitator settles through `Earmark.settle()`. Implemented as custom `SchemeNetworkServer`/`Facilitator`/`Client` on `@x402/core` 2.32.0.
- **Why a distinct scheme name rather than `exact` + `earmark-intent`** (a change from the plan's default): stock `exact` clients fall back to EIP-3009 for unknown transfer methods. Under `exact` they would pay from the agent's own wallet and bypass the envelope. A separate scheme name makes stock clients skip the offer instead. The README describes it as "a custom x402 v2 scheme", never as stock `exact`.
- **ERC-7710 upgrade: not doing it.** The released SDK has no erc7710 client, `permissionContext` is specific to each delegation manager so no stock client would produce ours, and it would need ERC-7579 calldata decoding plus tests in the contract.
- Pin `@x402/core` and `@x402/evm` to **2.32.0** exactly.

## Starter Guide V4 checked against the plan (23 Nov)

Matches the plan: the deadline, kickoff 16 Nov 06:00 UTC (build window start), tracks, chain ID, RPC, tUSD8 address and decimals, and the **judging weights** (Innovation 20; UX 15; Technical 15; Utility 15; Safety 15; Demo 10; Docs 10), identical to plan §1. Deliverables: public repo, evidence of Aevum integration, a live demo **or a packaged Docker image** (the plan's `docker-compose.yml` covers this), and docs covering problem, architecture, workflows and technologies. Pre-submit checklist includes "no private keys, .env files or API keys in the repo or commit history" and "repo opens in a logged-out browser".

Changes and corrections:

1. **Submission video is 2 to 3 minutes** (kickoff message). The plan's `DEMO_SCRIPT.md` runs 4 minutes; it must be cut to ≤ 3:00. **Separately, the top 5 get a 3 to 5-minute live video call**; winners are announced 15 Dec, 06:00 UTC. The 4-minute script fits that call.
2. **Agent key storage.** The Safety criterion names "secure key storage", and the guide suggests encrypted key modules for AI signers. **Proposed:** the agent CLI and facilitator load keys from a Foundry encrypted keystore (`cast wallet import`, password prompt or env-scoped password) and fall back to `.env` only in local/CI mode. Small job; adds a row to the threat table.
3. **WebSocket:** the guide lists `wss://rpc-test.qday.info`; re-probed 23 Nov, the handshake fails (non-101). Ground rule 4 (HTTPS polling only) stands.
4. **Names:** the guide calls the network **"QDay Aevum Testnet"**; use that as `chainName` in `wallet_addEthereumChain` (the plan used the wiki's "QDay Aevum"). The guide's Key Resources lists `explorer.qday.info`, but the testnet explorer is `explorer-test.qday.info` (§4.1); keep the latter.
5. The guide lists the web faucet first; the Discord faucet worked for us. The web-faucet decision is unchanged.

## Key storage: decided 23 Nov (user approved)

- All five testnet keys move into **Foundry encrypted keystores** (`~/.foundry/keystores/earmark-<role>`, Web3 Secret Storage v3: scrypt + AES-128-CTR) via `scripts/import-keys.sh`. The script confirms each keystore decrypts to the right address before it blanks the `*_PRIVATE_KEY` lines in `.env`.
- `forge script` / `cast send` use `--account earmark-<role>` (password prompt, or `--password-file` for unattended runs).
- **SDK (Phase 3):** `loadSigner(role)` decrypts the keystore named by `<ROLE>_ACCOUNT` with `KEYSTORE_PASSWORD` or an interactive prompt. It falls back to `<ROLE>_PRIVATE_KEY` only on the local fork (chain 440050/31337), or when `ALLOW_PLAINTEXT_KEYS=1` (CI). It refuses well-known anvil keys off local chains. It never logs key material.
- **Hosted services** (facilitator, relayer): the host's secret store supplies the keystore JSON and password. Stated as a limit in the README: a hot service key is still a hot key; the controls that bound it are a facilitator that can only call `settle()` with agent-signed intents, and a relayer with a daily transaction cap.
- Threat table gains a row: "key file stolen from disk → encrypted at rest; agent key holds no funds; envelope caps bound any misuse".

## Name and track: decided 23 Nov (user confirmed)

- **Name: Earmark.** No payments or crypto project uses it (checked 23 Nov). Existing uses: an Elixir Markdown parser (`pragdave/earmark`), a Laravel package, a text-to-speech tool, a dormant GitHub org `earmark`. The unscoped npm name `earmark` is taken by an unrelated AI-agent UI tool. The SDK publishes as `@earmark/sdk` if the scope is free, else `earmark-sdk` (free on 23 Nov). The repo goes under the user's account as `earmark`. Not yet checked: the QDay Discord, for another entrant using the name.
- **Track: Native AI Assistants**, plus Decentralized Payments as a second track if the form allows. Prizes are one overall pool, so the track is framing.
- **Rubric:** the seven weighted criteria in Starter Guide V4 (see above) are the scoring basis; DoraHacks' eighth line, ecosystem contribution, is still covered.

**Phase 0 done-when met on 23 Nov:** every item answered here, the throwaway contract deployed and verified, name and rubric confirmed. Carried forward: run `scripts/import-keys.sh`; `ANTHROPIC_API_KEY` by 2 Dec.

## Phase 1: Earmark contract (23 Nov)

`contracts/src/Earmark.sol` + `interfaces/IEarmark.sol`, `IERC3009.sol`. Implements plan §7.1 to §7.4: singleton, no admin, funded envelopes, agent-signed EIP-712 intents (domain "Earmark", "1"), refusal receipts, approval queue, close-out, freeze.

**Done-when, all met:**
- 64 unit, fuzz and invariant tests pass, plus 8 fork tests against real tUSD8 (Phase 0 probes, a full gasless-deposit → open → pay → refuse → close → withdraw cycle, and a simulated blacklisted payee).
- Coverage on `Earmark.sol`: **100%** lines (194/194), statements, branches (52/52) and functions.
- `forge fmt --check` is clean; `check-shanghai.mjs`: 4 blobs Shanghai-safe.
- Runtime size 14,827 B (9,749 B under the limit).
- Invariants (solvency, `spent <= budget`, paid == spent, off-scope payee never paid) hold over 128 runs × 200 calls with `fail_on_revert = true`: 25,600 calls, 0 reverts, all nine handler actions exercised.

**Gas (median):** `settle` 151k, `openEnvelope` 223k, `deposit` 58k, `depositWithAuthorization` 42k to 117k, `approve` 119k, `closeEnvelope` 39k. At 1 gwei a paid settle costs ≈ 0.00015 tQDAY.

**Choices beyond the plan's spec:**
1. **Gas-starvation guard.** If the token transfer fails while less than 1/63 of the pre-call gas remains, `settle`/`approve` revert `InsufficientGas` instead of recording `TransferFailed`. Otherwise a relayer could under-fund gas to burn a valid intent. Tested with a gas-hogging token. Threat table row: "malicious relayer starves gas".
2. **One receipt per intent.** A queued intent's receipt is updated in place on approve or reject (status, reason, timestamp, block) rather than pushing a second one. The `PaymentQueued` → `PaymentApproved`/`Rejected` events keep the history, and `blockNumber` points at the deciding block.
3. **Validity window** is `[validAfter, validBefore)`. Envelope expiry: payments refused and anyone may close from `expiresAt` onward, so pay-and-refund never overlap (regression-tested).
4. **Budget ceiling `type(uint96).max`** so receipt amounts pack into 4 slots. A refused intent with a larger amount stores `amount = type(uint96).max` (saturated); the event carries the exact amount.
5. **Deposits credit the measured balance change**, not the requested amount. This makes no difference for tUSD8 and is safe if the token ever charges fees.
6. `approvalThreshold` above `uint128` saturates. Approving while frozen records `OwnerFrozen` (the owner unfreezes first if they meant it).
7. Transfer via a low-level call that copies at most 32 bytes of return data (no return-bomb) and treats revert, `false` or malformed return as `TransferFailed`.
8. Extra views for the SDK and UI: `queuedIntent(digest)`, `scopeKey(payee, resourceId)`, `envelopeCount`, `PAYMENT_INTENT_TYPEHASH`, `MAX_DURATION`, `MAX_SCOPES`.

**Lint triage (forge lint, 28 warnings, none actioned):** `block-timestamp` is the intended expiry logic. `unsafe-typecast`: every cast is bounds-checked first. `reentrancy-*` fall on `nonReentrant` functions calling the immutable token only. `missing-events-access-control` is wrong here, since events exist (`PaymentQueued`/`Approved`/`Rejected`). `require-revert-in-loop` is the intended zero-payee scope check. The single `missing-zero-check` is on the Phase 0 `Smoke` contract.

## Code review before deploy (23 Nov, `/code-review high` on `Earmark.sol`)

Eight findings, seven fixed in `a202b9a`, one documented:

| Finding | Action |
| --- | --- |
| Gas guard ineffective through tUSD8's proxy: the proxy returns its 1/64 on inner OOG, so "gas left < 1/63" never fired and a relayer could still burn an intent as TransferFailed | **Fixed:** transfers get a fixed `TRANSFER_GAS = 100_000` (a real tUSD8 transfer uses ≈24k), and `InsufficientGas` reverts unless the full stipend can be forwarded. Regression: gas sweeps from 40k to 400k on a delegating-proxy mock **and on real tUSD8 (fork)** never yield TransferFailed |
| Relaying a time-gated intent early consumed it as IntentNotYetValid | **Fixed:** `settle` reverts `IntentNotYetValid()` without consuming. `Reason.IntentNotYetValid` removed from the enum |
| `getReceipts(id, offset, hugeLimit)` overflowed | **Fixed** |
| Malformed or high-s signatures surfaced OpenZeppelin errors | **Fixed:** `tryRecover` → `BadSignature` |
| `EnvelopeOpened` emitted the raw, unsaturated threshold | **Fixed:** emits the stored value |
| `topUp` / `setScope` allowed on expired envelopes | **Fixed:** revert `EnvelopeExpired()` |
| `remaining()` non-zero after expiry | **Fixed:** 0 once expired |
| Queued intents stay `Queued` after close | **Documented:** clearing them needs an unbounded loop. They can never be paid (`approve` records EnvelopeNotOpen); UIs show them as void |

Results after the fixes: 67 unit/fuzz/invariant tests and 9 fork tests pass; coverage 100% (200/200 lines, 51/51 branches); Shanghai-safe; runtime 14,840 B.

## Phase 2: Earmark deployed and verified (23 Nov 2026)

| Item | Value |
| --- | --- |
| Address | [`0x2649c049603c218deD74fA88c868F6a5a3F784C8`](https://explorer-test.qday.info/address/0x2649c049603c218deD74fA88c868F6a5a3F784C8) |
| Deploy tx | [`0x5383a8f2…37853cc48`](https://explorer-test.qday.info/tx/0x5383a8f2aa01c3f7e5798aeec86eaf6e4560b8d40df0c995e8665ab37853cc48) |
| Block / time | 3,945,737 / 2026-11-23 20:20:25 UTC |
| Deployer | owner keystore `earmark-owner` (`0x067a…cA82`), legacy tx at 1 gwei, 3,300,331 gas |
| Deployed commit | `82ac193` (contract source identical to `a202b9a`) |
| Verification | Blockscout "Pass - Verified"; explorer shows name Earmark, solc 0.8.24, EVM shanghai, 74 ABI entries (read/write tabs) |
| On-chain checks | `token()` = tUSD8; `TRANSFER_GAS()` = 100000; `DOMAIN_SEPARATOR()` = `0x20b066fb…f2552a`, equal to the separator computed off-chain for ("Earmark", "1", 44005, address) |

Recorded in `docs/deployments.json`; forge's broadcast record is committed under `contracts/broadcast/Deploy.s.sol/44005/` (its sensitive-values cache stays ignored). `record-deployment.py` now reads the block timestamp via `cast`, because python.org's macOS Python has no TLS roots.

**Evidence:** `pnpm evidence` is built (next section). It ran on Aevum on 24 Nov at 18:15 UTC (envelope 1, blocks 4,023,597 to 4,023,622, commit `3abbb7a`). Read back independently the same day: all seven transactions succeeded at the recorded blocks with the expected events, the envelope is closed with 0.022 spent and 0.028 returned, and the agent holds nothing. **Phase 2 is closed.**

## Phase 3: SDK, x402 and the evidence script (23 Nov)

`@earmark/sdk` (`packages/sdk`) with `chain`, `tusd8`, `earmark`, `signer`, `x402-server` and `x402-client`, plus `scripts/evidence.ts`. Pins: pnpm 10.8.1, TypeScript 5.9.3, tsx 4.23.15, viem 2.57.12 and `@types/node` 22.20.5 as in the kit; `@x402/core` 2.32.0; Vitest 5.1.1.

**Results:** 69 SDK unit tests, 34 SDK fork tests, 69 Solidity unit/fuzz/invariant tests (two new: hash vectors shared with the SDK) and 9 Solidity fork tests pass. The current build's creation code equals the deployed transaction's input. Four mutations (in-flight sharing, lost-broadcast lookup, pending tracking and quote binding removed) each fail a test. A fresh clone runs `pnpm evidence --fork`. The testnet path was rehearsed on a fork reporting chain 44005 with throwaway keys, including a re-run and recovery from a run killed half way.

**Choices and changes from the plan:**
1. **`extra.paymentFlow: "upfront"`.** x402 v2 section 6.1 requires it when settlement happens before the resource is served. Clients reject any other flow.
2. **Types, schemas and header encoders from `@x402/core`, our own request flow.** The spike planned custom `SchemeNetworkServer`/`Facilitator`/`Client` classes. Quotes are issued per request, refusals must reach the chain, and a queued payment resumes later, so the stock resource server's flow was not used. `@x402/evm` is not installed. Stock x402 clients therefore cannot pay an `earmark` quote; `earmarkFetch` can.
3. **No viem `nonceManager`** (plan 9.4 named it). `sendLegacy` signs and broadcasts as separate steps so the hash is known first, and serialises broadcasts per account. viem resets its manager after a failed send, but a concurrent send may already hold the next nonce and would be stranded behind the gap. A fork test covers this.
4. **The hash is computed before broadcast**, so an unacknowledged send is looked up, never repeated. An unconfirmed settlement is answered as `settlement_pending`.
5. **Redelivery is bounded:** one signed payment is served at most 5 times within 10 minutes of first delivery. Without a bound, one payment would buy a live resource forever.
6. **Refusals have their own daily cap** (100 of 500 transactions), since they cost the merchant gas and earn nothing.
7. **Outcomes are read from the chain.** `earmarkFetch` with a `client` reports a claimed payment the chain does not show as `Unknown`.
8. **`settle` gas limit is fixed at 700,000.** Measured on first payments: paid 236,745, refused 186,631, queued 347,163.
9. **Evidence uses the gasless deposit**, and tops the facilitator up from the owner (0.05 tQDAY) when it holds less than 0.01. The Earmark address on the local fork is the Aevum one, so no fork deploy is needed.

**Known limits:** quotes live in the merchant's memory by default, so a restart loses queued and in-flight quotes (the payment stays visible on chain; pass a persistent `QuoteStore`, as the merchant does since Phase 4). Rate limits are per process.

## Phase 4: merchant, and the scripted half of Phase 5 (24 Nov)

`apps/merchant` (Hono, six endpoints of the plan plus `GET /api/catalog`), `apps/agent` (tools and five scripted scenarios), `pnpm recycle`, and `sqliteQuoteStore` in `@earmark/sdk/x402-server/sqlite`.

**Results:** SDK 81 unit and 38 fork tests, merchant 16 unit and 4 fork tests, agent 9 fork tests, all passing. `pnpm merchant`, `pnpm agent scenario`, `pnpm recycle` and `curl` were also run as separate processes on a fork.

**Run on Aevum (24 Nov):** `pnpm agent scenario all --approve` against `pnpm merchant` on localhost. Envelopes 2 to 6, 23 transactions in blocks 4032528 to 4032625, read back separately from the RPC: all succeeded with the expected events.

| Scenario | Envelope | Spent | Refused | Returned | Outcome on chain |
|---|---|---|---|---|---|
| happy | 2 | 0.012 | 0 | 0.038 | two payments executed |
| off-task | 3 | 0 | 0.02 | 0.05 | [refused, reason 6 NotInScope](https://explorer-test.qday.info/tx/0x5b3831f6a12320fc3bba90161983d852ef08b1fbf2c02eff39a798808efd3d11) |
| over-budget | 4 | 0.01 | 0.01 | 0.005 | second payment refused, reason 8 ExceedsBudget |
| approval | 5 | 0.1 | 0 | 0.02 | queued, then [approved and executed in one transaction](https://explorer-test.qday.info/tx/0x083b008f42e6af40868caf884bc96256a8e584c44cbc87151eeef0114c4e0e9f) |
| after-close | 6 | 0.002 | 0.002 | 0.048 | payment after the close refused, reason 1 EnvelopeNotOpen |

0.124 tUSD8 spent, all held by the payee. Agent balance 0. Queued and executed digests in `approval` are the same.

**Choices and changes from the plan:**
1. **Quote store: Node's built-in SQLite.** No native dependency to compile in Docker. It is marked experimental in Node 22, and needs 22.13 or later. Writes are synchronous and flushed before a settlement is broadcast. A test kills a real merchant process with SIGKILL while a payment is queued, and again while one is settling: the queued one is served after approval, the settling one is paid once. Replacing the file with an in-memory database makes both tests fail.
2. **The owner closes the envelope, not the agent.** The plan has `finish_task` close it, but the agent holds no gas, so it cannot send that transaction. The agent asks, and the owner's account closes. The contract still accepts a close from the agent.
3. **`approval` waits for the dashboard,** or takes `--approve` to use the owner's key until the dashboard exists.
4. **Sample data is fixed and says so** in every response, so a live source cannot fail after a payment. Bad parameters get 400 before any payment is asked for.
5. **`GET /api/catalog`** is new: the web app picks an envelope's scope from it. The owner's side recomputes resource ids and checks the payee itself rather than trusting the catalogue.
6. **Recycle uses a signed EIP-3009 transfer** submitted by the owner, because the payee holds no gas.
7. **LLM mode moves from `@anthropic-ai/sdk` to OpenRouter** (user's choice), default `deepseek/deepseek-v4.1-flash-1017`, listed with tool support on 24 Nov. Nothing in the trust model depends on the model. Not built yet.

**Known limits:** daily caps and rate limits still live in memory, so a restart resets them. One merchant process per facilitator key.

## Phase 6: web app (24 Nov)

`apps/web` (Next.js): landing page, public statements at `/e/<id>` with CSV and JSON export, live demo at `/demo`, owner's dashboard at `/app`, and the gasless deposit relayer at `/api/relay/deposit`. Run it with `pnpm web` or `pnpm web --fork`.

**Choices and changes from the plan:**
1. **Next.js 16.4.6, not the kit's 16.4.3.** 16.4.5 fixes published advisories, one of them for self-hosted apps. Same minor version.
2. **No RainbowKit.** Its wallet bundle pulls in a Coinbase SDK whose optional `@x402/*` peers do not resolve next to ours, so the app would not build. wagmi's EIP-6963 discovery finds every browser wallet. The audit's remaining advisories are in wagmi's unused connectors and in a validator inside viem's types.
3. **Statements need no indexer.** `envelopeHistory` in the SDK reads receipts from the contract and finds the other blocks (opened, topped up, queued, closed) by searching past state, which the public RPC serves. Top-ups are found because the budget only grows. Later scope edits are shown as the current scope, not as history.
4. **"Final time" is an observation.** The chain does not record when the `finalized` tag passed a block, so exports give the time this server first saw it final, and say so.
5. **The live demo uses a new agent key for every run,** kept in memory. A fixed agent address could be sent dust, which would fail the "agent holds nothing" check. The owner key is a separate role, `DEMO_OWNER_*`. One run at a time, 3 runs a minute and 20 a day per IP, and a daily spend limit (`DEMO_DAILY_TUSD8`).
6. **"Play the agent" is new.** The dashboard can make an agent key in the browser (session storage only) and buy with it, so a first-time owner sees a payment and a refusal without running code. The app never asks for a key.
7. **The relayer refuses deposits under 0.01 tUSD8,** because each one costs it gas, and counts a payer's allowance only after checking the signature.
8. **Hosting: Railway for both apps** (user agreed 24 Nov), one instance each. `<ROLE>_KEYSTORE` carries an encrypted keystore as a host secret. Dockerfiles built and run locally against Aevum.

**Results:** web 34 unit and 8 fork tests; SDK gains 3 history fork tests and a keystore test. Driven in Chrome with a scripted wallet on a fork at 1280px and 375px: wrong network (44001), add and switch, gasless and normal deposit, open, pay, refuse, queue, approve, reject, freeze, unfreeze, close, withdraw. From a connected wallet to an open envelope took 12 seconds with no human reading time. No page scrolls sideways at 375px.

**On Aevum (24 Nov):** the user ran the live demo from the local web app: envelope 7 (hijack, refused NotInScope, 0.05 returned) and envelope 8 (0.1 queued, approved in the page, paid, 0.02 returned), each with a new agent key. Envelope 8's four transactions were read back as successful.

**Real MetaMask on Aevum (24 Nov):** the user's wallet `0x6416…84c1` deposited 0.2 tUSD8 gaslessly ([`0xabb5…c6ba`](https://explorer-test.qday.info/tx/0xabb59bb26079ffc877f5f46c2c588c4991d1ad24a6d0cb3ee2da09c8f3a8c6ba), sent and paid for by the relayer), opened envelope 9 (its only transaction), then played the agent: weather paid, leads refused NotInScope. Read back from the chain; the agent holds nothing.

**Found by using a real wallet:** (1) MetaMask rejects with plain objects, and the app had several copies of viem, so `instanceof` checks missed wallet and revert errors. The SDK now matches errors by name and code. (2) MetaMask refused to sign with 4100 while showing the site as connected. Its code (13.58.0) keeps permissions per network and can add a network with no accounts, so the app asks for the account on chain 44005 and retries once; a 4100 comes before anything is signed. The user's retry took that path: MetaMask's log shows the two-part permission request at 14:48:24 PST, approved at 14:48:27, and the retry's `eth_requestAccounts` 2 ms later. The deposit's block is stamped 14:48:26 because Aevum's clock was about 15 s behind the local one (compared at 14:59). **From scratch, as a judge would (24 Nov):** with the network deleted and no site connected, the user saw connect, add network, then a second connect request in the middle of the deposit, then the signature; 0.01 tUSD8 was deposited gaslessly ([`0x2013…a227`](https://explorer-test.qday.info/tx/0x2013018ec8d62fa5228d64dad28098157a186ce4bca00b8480f67adc1684a227), read back). So the account is now asked for right after the network is added, with a line saying why; the deposit still asks if that was refused. Connecting also keeps the connect card on screen, so a cancelled request is explained. Checked in headless Chrome with a fake wallet, then with MetaMask from a deleted network again: connect, add network, connect again with the explanation on the page, and the deposit went to the signature request with no connect request in between. Refusing the second request was checked with the fake wallet only.

**Not yet done:** deployment, top-up submitted through the browser (its contract call is covered by SDK tests).

## Phase 7: packaging (8 Dec)

- Added `LICENSE` (MIT), the full README, `docs/FEEDBACK.md`, `docker-compose.yml` with `apps/agent/Dockerfile`, and a line on the setup screen that the Discord faucet has been reported empty since 3 Dec.
- **Compose:** the web app and agent share the merchant's network (`network_mode: service:merchant`), so `http://localhost:4021` is the same merchant for the browser, the web server and the agent. Keystores are mounted read-only from `~/.foundry/keystores`; `KEYSTORE_PASSWORD` comes from the shell. Checked with throwaway keys: the merchant connects to Aevum and answers 402 with a quote, every web route answers 200, the web server reads the merchant's catalogue, and `docker compose run --rm agent list` works. The real keystores are readable by the container's `node` user.
- **Tests on 8 Dec:** contract 69 unit, fuzz and invariant tests pass; SDK 91, merchant 16 and web 45 unit tests pass. Fork suites not rerun.
- **Feedback items reproduced on 8 Dec**, changing the plan in three places: the "on its way" line is only in the kit's `web/src/app/docs/page.tsx` (line 99), not its README, so the docs pull request touches one file; the wiki's contracts page is a "page not found" served with HTTP 200, not a 404; and [PR #7](https://github.com/qday-io/aevum-starter-kit/pull/7) (astrorehan, 30 Nov) already fixes the "verification isn't working" lines, so we will not open the second pull request. The web faucet's tQDAY contract was refilled with 10,000 tQDAY on 7 Dec.

## Open items for the user

- [x] Run `/faucet 0x067a8388c9db5F25B184350DC9B92832a947cA82` in QDay Discord `#faucet`.
- [x] Approve the first testnet deploy (Smoke).
- [x] Put *Starter Guide V4.pdf* in the project folder so it can be checked against the plan.
- [x] Approve the encrypted-keystore change (approved 23 Nov).
- [x] Run `bash scripts/import-keys.sh` in a terminal (done 23 Nov; five keystores verified).
- [x] Confirm the name and the rubric (23 Nov).
- [x] Choose the track (23 Nov).
- [x] Run `pnpm evidence` in a terminal, then commit `docs/deployments.json` and `README.md` (24 Nov).
- [x] Model key for LLM mode: `OPENROUTER_API_KEY` is set (24 Nov).
- [x] In `.env`, set `AGENT_MODEL=deepseek/deepseek-v4.1-flash-1017` (24 Nov).
- [x] Run `pnpm merchant` and `pnpm agent scenario all --approve` on Aevum (24 Nov).
- [x] Choose hosting: Railway for both (24 Nov).
- [ ] Try the web app on Aevum: `pnpm merchant` and `pnpm web`.
- [ ] Before deploying: a small demo owner account, and more tQDAY for the facilitator.
- [ ] Make the GitHub repo public (404 logged out on 8 Dec).
- [ ] Deploy the merchant and web app to Railway, then put the live URL at the top of the README.
- [ ] Create the BUIDL on DoraHacks.
- [x] Send the relayer (`0xe678…ddB6`) some tQDAY before Phase 6 (0.05 on 24 Nov).
