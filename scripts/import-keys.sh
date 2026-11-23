#!/usr/bin/env bash
# Moves Earmark's testnet private keys out of plaintext .env into Foundry's encrypted keystore
# (~/.foundry/keystores/earmark-<role>, scrypt + AES-128-CTR, password typed by you).
#
# Run it yourself in a terminal (it needs to prompt for a password):
#   bash scripts/import-keys.sh
#
# For each role it imports the key, then decrypts the keystore once more to confirm the password
# and address. Only when every role checks out does it blank the *_PRIVATE_KEY lines in .env and
# add *_ACCOUNT lines. Nothing is printed except addresses. A copy of the old .env is NOT kept.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$PATH:$HOME/.foundry/bin"
[ -f .env ] || { echo "no .env here"; exit 1; }
[ -t 0 ] || { echo "run this in an interactive terminal: it prompts for a password"; exit 1; }

# role : env var holding the key
ROLES=(owner:OWNER_PRIVATE_KEY agent:AGENT_PRIVATE_KEY facilitator:FACILITATOR_PRIVATE_KEY \
       relayer:RELAYER_PRIVATE_KEY merchant-payee:MERCHANT_PAYEE_PRIVATE_KEY)

getenv() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }

echo "Choose ONE password for all five keystores and save it in your password manager first."
echo "If it is lost, these wallets (and the faucet tQDAY, which cannot be claimed again) are lost."
echo

for entry in "${ROLES[@]}"; do
  role=${entry%%:*}; var=${entry#*:}; name="earmark-$role"
  key=$(getenv "$var")
  [ -n "$key" ] || { echo "$var is empty in .env (already imported?)"; exit 1; }
  want=$(cast wallet address --private-key "$key")
  if [ -f "$HOME/.foundry/keystores/$name" ]; then
    echo "$name already exists, skipping import"
  else
    echo "== $name ($want)"
    cast wallet import "$name" --private-key "$key" >/dev/null
  fi
  echo "   confirm the password for $name:"
  got=$(cast wallet address --account "$name")
  [ "$got" = "$want" ] || { echo "address mismatch for $name: $got != $want; .env left unchanged"; exit 1; }
  echo "   ok $got"
done
unset key

# All five verified: blank the plaintext keys and record the keystore account names.
tmp=$(mktemp); umask 077
awk '
  /^(DEPLOYER|OWNER|AGENT|FACILITATOR|RELAYER|MERCHANT_PAYEE)_PRIVATE_KEY=/ { split($0, a, "="); print a[1] "="; next }
  { print }
' .env > "$tmp"
cat >> "$tmp" <<'EOF'

# Encrypted Foundry keystores (~/.foundry/keystores). forge/cast: --account <name>.
# Node tools decrypt these with KEYSTORE_PASSWORD or a prompt (see docs/DECISIONS.md).
DEPLOYER_ACCOUNT=earmark-owner
OWNER_ACCOUNT=earmark-owner
AGENT_ACCOUNT=earmark-agent
FACILITATOR_ACCOUNT=earmark-facilitator
RELAYER_ACCOUNT=earmark-relayer
MERCHANT_PAYEE_ACCOUNT=earmark-merchant-payee
EOF
mv "$tmp" .env && chmod 600 .env
echo
echo "Done. Plaintext keys removed from .env; keystores are in ~/.foundry/keystores/."
