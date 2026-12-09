#!/usr/bin/env bash
# Release workflow helper. Reads the signing secrets from the environment,
# passes the ones that are set on to the build step, and writes a Tauri config
# overlay to <out-config>. Every missing secret only means "unsigned": the
# build still succeeds and the log says what was skipped.
# Usage: ci-signing.sh <Windows|macOS|Linux> <out-config>
set -euo pipefail

os="$1" out="$2"
bundle=()

note() { echo "::notice::$*"; }
warn() { echo "::warning::$*"; }
keep() { # export non-empty variables to later steps (values stay masked in logs)
  for name in "$@"; do
    local value="${!name:-}"
    [ -n "$value" ] || continue
    { echo "$name<<__MAURF_EOF__"; echo "$value"; echo "__MAURF_EOF__"; } >> "$GITHUB_ENV"
  done
}

# Update signature (all platforms): what installed apps verify before updating.
pubkey_set=false
grep -Eq '"pubkey": "[^"]+"' src-tauri/tauri.conf.json && pubkey_set=true
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  keep TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  bundle+=('"createUpdaterArtifacts": true')
  $pubkey_set || warn "TAURI_SIGNING_PRIVATE_KEY is set but tauri.conf.json has no update public key: this build will never check for updates. Run scripts/release/gen-update-key.sh."
  note "Update packages will be signed."
else
  warn "TAURI_SIGNING_PRIVATE_KEY is not set: building without update signatures, so installed copies will not be offered this release."
fi

case "$os" in
  Windows)
    if [ -n "${AZURE_CLIENT_ID:-}" ] && [ -n "${AZURE_SIGNING_ENDPOINT:-}" ]; then
      keep AZURE_CLIENT_ID AZURE_CLIENT_SECRET AZURE_TENANT_ID
      cargo install --locked artifact-signing-cli
      bundle+=("\"windows\": {\"signCommand\": \"artifact-signing-cli -e $AZURE_SIGNING_ENDPOINT -a $AZURE_SIGNING_ACCOUNT -c $AZURE_SIGNING_PROFILE -d Maurf %1\"}")
      note "Windows: signing with Azure Artifact Signing."
    elif [ -n "${WINDOWS_CERTIFICATE:-}" ]; then
      thumbprint="$(powershell.exe -NoProfile -NonInteractive -Command '
        $pfx = Join-Path $env:RUNNER_TEMP "maurf-signing.pfx"
        [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE))
        $password = ConvertTo-SecureString -String $env:WINDOWS_CERTIFICATE_PASSWORD -Force -AsPlainText
        $cert = Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password $password
        Remove-Item $pfx
        $cert.Thumbprint' | tr -d '\r\n')"
      [ -n "$thumbprint" ] || { echo "::error::Could not import WINDOWS_CERTIFICATE."; exit 1; }
      bundle+=("\"windows\": {\"certificateThumbprint\": \"$thumbprint\", \"digestAlgorithm\": \"sha256\", \"timestampUrl\": \"http://timestamp.digicert.com\"}")
      note "Windows: signing with the certificate from WINDOWS_CERTIFICATE."
    else
      warn "No Windows signing secrets: the installer is unsigned and SmartScreen will warn users (see RELEASING.md)."
    fi
    ;;
  macOS)
    if [ -n "${APPLE_CERTIFICATE:-}" ]; then
      # Tauri imports the certificate, signs, and notarizes when the Apple ID is set.
      keep APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY
      if [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
        keep APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
        note "macOS: signing and notarizing."
      else
        warn "macOS: signing without notarization (APPLE_ID, APPLE_PASSWORD or APPLE_TEAM_ID missing); Gatekeeper will warn users."
      fi
    else
      # Ad-hoc: Apple Silicon refuses to run unsigned code at all.
      bundle+=('"macOS": {"signingIdentity": "-"}')
      warn "No APPLE_CERTIFICATE: the app is ad-hoc signed only; users must allow it in System Settings > Privacy & Security (see RELEASING.md)."
    fi
    ;;
esac

(IFS=,; echo "{\"bundle\": {${bundle[*]:-}}}") > "$out"
echo "Tauri config overlay: $(sed -E 's/("certificateThumbprint": ")[^"]+/\1…/' "$out")"
