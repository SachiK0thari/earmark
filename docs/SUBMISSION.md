# Submission

Answers for the DoraHacks BUIDL form, and the facts a judge checks first. Both links are filled in; copy these answers into the BUIDL.

## Facts

| | |
| --- | --- |
| Repo | https://github.com/SachiK0thari/earmark (MIT) |
| Contract | [`0x2649c049603c218deD74fA88c868F6a5a3F784C8`](https://explorer-test.qday.info/address/0x2649c049603c218deD74fA88c868F6a5a3F784C8), Aevum testnet (chain 44005), source verified on the explorer |
| Deployed | 23 Nov 2026, block 3945737, commit [`82ac193`](https://github.com/SachiK0thari/earmark/commit/82ac193b6e72d5e0ecd9fa71789171b26f2abde1) |
| Evidence | [README, Evidence on chain](https://github.com/SachiK0thari/earmark#evidence-on-chain): deposit, open, paid, refused, queued, approved, close |
| Live demo | [web-production-4c3d23af.up.railway.app/demo](https://web-production-4c3d23af.up.railway.app/demo), no wallet needed |
| Demo video | [youtu.be/x8HsJjAvQgI](https://youtu.be/x8HsJjAvQgI) |
| First commit | 23 Nov 2026, after the 16 Nov kickoff |

## Form answers

**Name:** Earmark

**Tagline:** Budgets for AI agents scoped to one task and its endpoints: the wrong purchase is refused even at an allowed merchant, and the change comes back.

**Tracks:** Native AI Assistants. Add Decentralized Payments if the form allows a second.

**Tags:** x402, AI agents, stablecoin, tUSD8, EIP-3009, agentic payments, Aevum

**Links:** GitHub as above. Website: https://web-production-4c3d23af.up.railway.app/demo. Video: https://youtu.be/x8HsJjAvQgI

**Description** (paste as Markdown):

```markdown
## Earmark: task budgets down to the endpoint

An owner sets tUSD8 aside for one task. The agent pays per request over x402, only inside that task's limits. Every attempt, paid or refused, leaves a receipt on chain, and the unspent budget returns when the task closes.

**The limits are enforced by the contract when a payment settles, not by the agent's code.**

### The problem
Handing an agent a card or a key is all-or-nothing: no budget, scope or expiry. A daily allowance doesn't fix it: a hijacked agent can still spend the whole allowance on anything at an allowed merchant. Teams whose agents buy APIs and data per request want to say "this job may spend 0.20 on weather and FX data, and nothing else", and know it holds even if the agent is tricked or its key leaks.

### What Earmark adds
1. **Scope down to the endpoint, per task.** Merchant allowlists stop the wrong merchant; Earmark also stops the wrong purchase. Same merchant, under every cap, and still refused, because that endpoint is not part of this task.
2. **The budget is set aside, and the change comes back.** Opening an envelope moves the budget out of the owner's balance, so two tasks never draw on the same money. Closing it returns what was not spent, and the agent's key is useless from that moment.
3. **Each payment bound to the merchant's quote.** The agent signs the hash of the exact x402 quote, so neither side can change the price or the item afterwards, and a quote pays once.

Refusals are written to the chain with the rule that fired, so the audit trail includes what was blocked.

### How it works
- **Earmark.sol** on Aevum testnet (source verified): envelopes with budget, per-payment cap, endpoint scope, expiry and approval threshold.
- **Gasless deposit:** the owner signs one EIP-3009 authorisation; a relayer pays the gas.
- **x402 v2 on eip155:44005:** the merchant runs its own facilitator and settles the agent's signed intent. The agent key holds no tUSD8 and no gas.
- **Approval queue:** payments above the threshold wait for the owner; the agent's original signature is paid on approval.
- **TypeScript SDK**, demo merchant, an agent with scripted scenarios and an LLM mode (a model decides what to buy, from desk notes that carry a prompt injection), and a Next.js app with public statements (CSV/JSON export) and a no-wallet live demo.

### Proof on chain
Contract: 0x2649c049603c218deD74fA88c868F6a5a3F784C8 (chain 44005). Every step of envelope 1 (deposit, open, paid, refused, queued, approved, close) is linked to the explorer in the README.

### Try it
- Live demo, no wallet needed: https://web-production-4c3d23af.up.railway.app/demo
- Video: https://youtu.be/x8HsJjAvQgI
- Run it locally on a throwaway fork with no keys or funds: see the README Quickstart.

Based on the Aevum Starter Kit (MIT, PQA Labs).
```

**Team:** solo. Confirm on the form that the account submitting is the registered one.

## Before filing the final version (10 Dec)

- [x] Live demo link filled in
- [x] Video link filled in, here and in the README (still to do: the BUIDL)
- [x] `pnpm evidence`: not re-run (9 Dec). The 24 Nov evidence is permanent and verified, and the video shows that table
- [x] Repo opens in a logged-out browser (checked 9 Dec, after the push)
