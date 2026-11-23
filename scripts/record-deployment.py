#!/usr/bin/env python3
"""Reads forge's broadcast record for Deploy.s.sol on a chain and writes docs/deployments.json.

Usage: python3 scripts/record-deployment.py <chainId> <gitCommit>
Only public data is recorded: addresses, hashes, block numbers, compiler settings.
"""
import json
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
chain_id, commit = sys.argv[1], sys.argv[2]
run = json.loads((ROOT / f"contracts/broadcast/Deploy.s.sol/{chain_id}/run-latest.json").read_text())

tx = next(t for t in run["transactions"] if t["transactionType"] == "CREATE" and t["contractName"] == "Earmark")
receipt = next(r for r in run["receipts"] if r["transactionHash"] == tx["hash"])
if int(receipt["status"], 16) != 1:
    sys.exit("deploy transaction failed")

block = int(receipt["blockNumber"], 16)
rpc = {"44005": "https://rpc-test.qday.info"}.get(chain_id)
timestamp = None
if rpc:
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_getBlockByNumber", "params": [hex(block), False]})
    req = urllib.request.Request(rpc, body.encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        timestamp = int(json.load(r)["result"]["timestamp"], 16)

def checksum(addr):
    return subprocess.run(["cast", "to-check-sum-address", addr], capture_output=True, text=True, check=True).stdout.strip()


out_path = ROOT / "docs/deployments.json"
data = json.loads(out_path.read_text()) if out_path.exists() else {}
data[chain_id] = {
    "Earmark": {
        "address": checksum(tx["contractAddress"]),
        "deployTx": tx["hash"],
        "deployBlock": block,
        "deployedAt": datetime.fromtimestamp(timestamp, timezone.utc).isoformat() if timestamp else None,
        "deployer": checksum(tx["transaction"]["from"]),
        "gasUsed": int(receipt["gasUsed"], 16),
        "constructorArgs": tx.get("arguments"),
        "gitCommit": commit,
        "compiler": {"solc": "0.8.24", "evmVersion": "shanghai", "optimizerRuns": 200},
    }
}
out_path.write_text(json.dumps(data, indent=2) + "\n")
print(json.dumps(data[chain_id], indent=2))
