#!/usr/bin/env bash
# Creates the key pair that signs Maurf updates (minisign / Ed25519).
#   public key  -> written into src-tauri/tauri.conf.json (built into the app)
#   private key -> stays on your machine; you copy it into a GitHub secret
# Usage: scripts/release/gen-update-key.sh [path-for-private-key]
set -euo pipefail
cd "$(dirname "$0")/../.."

key="${1:-$HOME/.maurf-release/maurf-updater.key}"
conf="src-tauri/tauri.conf.json"

if grep -Eq '"pubkey": "[^"]+"' "$conf" && [ "${FORCE:-}" != "1" ]; then
  echo "$conf already has an update public key." >&2
  echo "Replacing it means every installed copy refuses updates signed with the new key." >&2
  echo "Only if you really mean to (e.g. the old key leaked), run again with FORCE=1." >&2
  exit 1
fi
if [ -e "$key" ]; then
  echo "$key already exists; refusing to overwrite a signing key." >&2
  exit 1
fi

mkdir -p "$(dirname "$key")"
chmod 700 "$(dirname "$key")"
echo "Choose a strong password when asked, and keep it with the key."
pnpm tauri signer generate --write-keys "$key"
chmod 600 "$key"

pub="$(tr -d '\r\n' < "$key.pub")"
sed -i.bak -E "s|\"pubkey\": \"[^\"]*\"|\"pubkey\": \"$pub\"|" "$conf" && rm "$conf.bak"
grep -q "$pub" "$conf" || { echo "Could not write the public key into $conf" >&2; exit 1; }

cat <<EOF

Done. The public key is now in $conf (commit that file).

Next, in GitHub > your repository > Settings > Secrets and variables > Actions, add:
  TAURI_SIGNING_PRIVATE_KEY           = the whole content of $key
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD  = the password you just chose

Back up $key and its password somewhere safe and offline (a password manager
plus an encrypted USB stick). If you lose them, installed copies can never be
updated again. Never commit the private key.
EOF
