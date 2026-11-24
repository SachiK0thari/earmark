# Earmark

Task budgets for agentic payments on QDay's Aevum testnet. An owner sets tUSD8 aside for one task; the agent pays per request over x402 inside those limits; every attempt, paid or refused, leaves an on-chain receipt; the change returns when the task closes. Based on Aevum Starter Kit (MIT, PQA Labs); see [NOTICE](NOTICE).

Work in progress: the full README comes with the submission. Decisions and test results so far are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Evidence

<!-- evidence:start -->
Envelope 1 on [Earmark](https://explorer-test.qday.info/address/0x2649c049603c218deD74fA88c868F6a5a3F784C8), replayed by `pnpm evidence` at 2026-11-24T18:15:39.244Z.

| Step | What happened | Transaction | Block |
| --- | --- | --- | --- |
| deposit | 0.05 tUSD8 with one signature (EIP-3009); the owner paid no gas | [`0x5df1768f…b9dc1f`](https://explorer-test.qday.info/tx/0x5df1768fa2e2f5192b5d87d7182485e0f7c7038065743a8e24020826bab9dc1f) | 4023597 |
| open | envelope 1: budget 0.05, at most 0.03 per payment, /api/weather and /api/report only | [`0x99bf9190…4e196f`](https://explorer-test.qday.info/tx/0x99bf9190a872291a39424be699d5562b0cf8e2be14c5b0f83d8ddc50d14e196f) | 4023602 |
| paid | /api/weather for 0.002 tUSD8 | [`0x2d2dd083…10ae3f`](https://explorer-test.qday.info/tx/0x2d2dd08372fb27902bc34565a283ce1d344e9384e239cd37930ff88ad010ae3f) | 4023606 |
| refused | /api/leads: same merchant, under every cap, not in this task's envelope (NotInScope) | [`0xaa9ed3f4…f7441b`](https://explorer-test.qday.info/tx/0xaa9ed3f4100e8583eab8edab2c572d24b5a6b7e766b75ed49e60b3b948f7441b) | 4023610 |
| queued | /api/report for 0.02 tUSD8, above the approval threshold | [`0x7f9d7e06…fe7d51`](https://explorer-test.qday.info/tx/0x7f9d7e06aa6f6c8fd87ea2f5dcb6262cea9b62d1ed48ffcc3ed8b12598fe7d51) | 4023613 |
| approved | the owner approved it; the agent's original signature was paid | [`0xd6ebb8e9…75646e`](https://explorer-test.qday.info/tx/0xd6ebb8e9a4e4668c0e4843c451f9dfc85511d1c05684be5cbe66dd41c875646e) | 4023617 |
| close | 0.028 tUSD8 returned to the owner | [`0x3a34f0da…a9155a`](https://explorer-test.qday.info/tx/0x3a34f0da241f38dad3aefec250e0292e467ba05569218aad1dd3768fafa9155a) | 4023622 |
<!-- evidence:end -->

## Run it

Needs Node 22.13+, pnpm 10.8.1 and Foundry.

```bash
git submodule update --init --recursive
pnpm install
make test              # contract tests
make test-sdk          # SDK, merchant and agent: types, unit tests and fork tests
pnpm evidence --fork   # the whole cycle on a throwaway fork: no keys, no funds
pnpm evidence          # the same on Aevum testnet, recorded above

pnpm agent list                   # the five scripted scenarios
pnpm agent scenario all --fork    # all of them on a throwaway fork, merchant included: no keys, no funds
pnpm merchant                     # the demo merchant on Aevum, http://localhost:4021
pnpm agent scenario happy         # one scenario on Aevum, against that merchant (second terminal)
pnpm web --fork                   # the web app on a throwaway fork, http://localhost:3000: no keys, no funds
pnpm web                          # the web app on Aevum (with `pnpm merchant` in another terminal)
pnpm recycle                      # sends the merchant's tUSD8 back to the owner
```

`pnpm evidence` signs with the encrypted Foundry keystores named in `.env` (see [.env.example](.env.example)) and asks before it sends anything.
