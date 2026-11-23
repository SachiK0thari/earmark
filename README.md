# Earmark

Task budgets for agentic payments on QDay's Aevum testnet. An owner sets tUSD8 aside for one task; the agent pays per request over x402 inside those limits; every attempt, paid or refused, leaves an on-chain receipt; the change returns when the task closes. Based on Aevum Starter Kit (MIT, PQA Labs); see [NOTICE](NOTICE).

Work in progress: the full README comes with the submission. Decisions and test results so far are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Evidence

<!-- evidence:start -->
Not recorded yet.
<!-- evidence:end -->

## Run it

Needs Node 22+, pnpm 10.8.1 and Foundry.

```bash
git submodule update --init --recursive
pnpm install
make test              # contract tests
make test-sdk          # SDK types, unit tests and fork tests
pnpm evidence --fork   # the whole cycle on a throwaway fork: no keys, no funds
pnpm evidence          # the same on Aevum testnet, recorded above
```

`pnpm evidence` signs with the encrypted Foundry keystores named in `.env` (see [.env.example](.env.example)) and asks before it sends anything.
