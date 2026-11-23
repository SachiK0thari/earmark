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
- **Testnet deploy and explorer verification: pending** the owner wallet's tQDAY and the user's go-ahead (ground rule 10).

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

## x402 spike and competitor read

_Pending._

## Settlement method

_Pending the spike._

## Open items for the user

- [ ] Run `/faucet 0x067a8388c9db5F25B184350DC9B92832a947cA82` in QDay Discord `#faucet`.
- [ ] Approve the first testnet deploy (Smoke) once funded.
- [ ] Put *Starter Guide V4.pdf* in the project folder so it can be checked against the plan.
- [ ] Confirm the name "Earmark" (fallback "Counterfoil") and the rubric.
- [ ] Choose the track (default: Native AI Assistants).
- [ ] `ANTHROPIC_API_KEY` by 2 Dec.
