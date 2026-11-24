# Earmark developer commands. Contracts live in contracts/; chain config comes from .env.
SHELL := /bin/bash
export PATH := $(PATH):$(HOME)/.foundry/bin
-include .env
export

AEVUM_RPC_URL ?= https://rpc-test.qday.info
FORK_PORT ?= 8555
ANVIL_KEY0 := 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
LEGACY := --legacy --with-gas-price 1gwei

.PHONY: build test test-fork test-sdk abi coverage shanghai fork deploy-fork deploy-aevum verify-aevum

build:
	cd contracts && forge build --sizes

## Unit, fuzz and invariant tests (no network).
test:
	cd contracts && forge test --no-match-path 'test/fork/*'

## Fork tests against the real tUSD8 (reads the public RPC, spends nothing).
test-fork:
	cd contracts && forge test --match-path 'test/fork/*' --fork-url $(AEVUM_RPC_URL)

## SDK, merchant and agent: types, unit tests, then the tests on throwaway forks.
test-sdk: build
	node tools/gen-abi.mjs --check
	pnpm typecheck && pnpm test && pnpm -r --workspace-concurrency=1 test:fork

## Regenerate the SDK's ABI from the compiled contract.
abi: build
	node tools/gen-abi.mjs

coverage:
	cd contracts && forge coverage --no-match-path 'test/fork/*' --report summary

shanghai: build
	node tools/check-shanghai.mjs contracts/out

## Local fork of Aevum (chain id 440050). Signatures made here are invalid on 44005.
fork:
	anvil --fork-url $(AEVUM_RPC_URL) --chain-id 440050 --port $(FORK_PORT)

## Deploy to the local fork with anvil's first key.
deploy-fork:
	cd contracts && forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:$(FORK_PORT) \
		--private-key $(ANVIL_KEY0) --broadcast $(LEGACY)
	python3 scripts/record-deployment.py 440050 $$(git rev-parse HEAD)

## Deploy to Aevum testnet with the encrypted owner keystore (prompts for its password),
## record docs/deployments.json, then verify on Blockscout. Requires a clean git tree so the
## recorded commit is exactly what was deployed.
deploy-aevum:
	@test -z "$$(git status --porcelain)" || { echo "commit your changes first: the deployed commit is recorded"; exit 1; }
	@test "$$(cast chain-id --rpc-url $(AEVUM_RPC_URL))" = 44005 || { echo "RPC is not chain 44005"; exit 1; }
	cd contracts && forge script script/Deploy.s.sol --rpc-url $(AEVUM_RPC_URL) \
		--account $${DEPLOYER_ACCOUNT:-earmark-owner} --sender $(DEPLOYER_ADDRESS) --broadcast $(LEGACY)
	python3 scripts/record-deployment.py 44005 $$(git rev-parse HEAD)
	$(MAKE) verify-aevum

verify-aevum:
	cd contracts && forge verify-contract \
		$$(python3 -c 'import json;print(json.load(open("../docs/deployments.json"))["44005"]["Earmark"]["address"])') \
		src/Earmark.sol:Earmark --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ \
		--constructor-args $$(cast abi-encode "c(address)" $(TUSD8_ADDRESS)) --compiler-version 0.8.24 --watch
