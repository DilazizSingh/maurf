#!/usr/bin/env bash
# Writes the two release manifests from the built installers (RELEASING.md
# documents both formats):
#   update.json  what installed apps read: version, notes, and per platform the
#                package URL, its minisign signature and SHA-256
#   latest.json  what the website reads: newest installer per platform
# Usage: make-manifests.sh <version> <assets-dir> <owner/repo> <notes-file>
# With RELEASES_URL set (for example https://maurf.com/downloads) the files are linked
# from <RELEASES_URL>/v<version>/ on Maurf's server instead of GitHub Releases.
set -euo pipefail

version="$1" dir="$2" repo="$3" notes_file="$4"
server="${RELEASES_URL:-}"; server="${server%/}"
if [ -n "$server" ]; then
  [[ "$server" == https://* ]] || { echo "RELEASES_URL must start with https://" >&2; exit 1; }
  base="$server/v$version"
  notes_url="$(grep -oE '^https://[^/]+' <<<"$server")/changelog/"
else
  base="https://github.com/$repo/releases/download/v$version"
  notes_url="https://github.com/$repo/releases/tag/v$version"
fi
now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
notes="$(cat "$notes_file")"

sha() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
size() { wc -c < "$1" | tr -d ' '; }
find_one() { find "$dir" -maxdepth 1 -type f -name "$1" | head -n 1; }
entry() { # <file> -> {url, sha256, size, name}
  local name; name="$(basename "$1")"
  jq -n --arg url "$base/$name" --arg sha "$(sha "$1")" --argjson size "$(size "$1")" --arg name "$name" \
    '{url: $url, sha256: $sha, size: $size, name: $name}'
}

# Updater: package pattern -> platform keys. Linux packages only update the
# same kind of install; there is no bare linux key on purpose.
platforms='{}'
add_update() { # <pattern> <key>...
  local file; file="$(find_one "$1")"; shift
  [ -n "$file" ] || return 0
  if [ ! -f "$file.sig" ]; then
    echo "::warning::$(basename "$file") has no update signature; installed apps will not be offered it."
    return 0
  fi
  local item
  item="$(entry "$file" | jq --arg sig "$(cat "$file.sig")" '{url, signature: $sig, sha256}')"
  for key in "$@"; do platforms="$(jq --arg k "$key" --argjson v "$item" '. + {($k): $v}' <<<"$platforms")"; done
}
add_update '*-setup.exe' windows-x86_64 windows-x86_64-nsis
add_update '*_aarch64.app.bin' darwin-aarch64 darwin-aarch64-app   # Maurf.app.tar.gz, renamed (release.yml)
add_update '*_x64.app.bin' darwin-x86_64 darwin-x86_64-app
add_update '*.AppImage' linux-x86_64-appimage
add_update '*.deb' linux-x86_64-deb
add_update '*.rpm' linux-x86_64-rpm

if [ "$platforms" = '{}' ]; then
  echo "::warning::No signed packages, so no update.json: installed copies will not see this release. Set TAURI_SIGNING_PRIVATE_KEY (RELEASING.md)."
else
  jq -n --arg v "$version" --arg notes "$notes" --arg date "$now" --argjson p "$platforms" \
    '{version: $v, notes: $notes, pub_date: $date, platforms: $p}' > "$dir/update.json"
  echo "update.json: $(jq -r '.platforms | keys | join(", ")' "$dir/update.json")"
fi

# Website: one installer per platform.
downloads='{}'
add_download() { # <pattern> <key>
  local file; file="$(find_one "$1")"
  [ -n "$file" ] || return 0
  downloads="$(jq --arg k "$2" --argjson v "$(entry "$file")" '. + {($k): $v}' <<<"$downloads")"
}
add_download '*-setup.exe' windows-x64
add_download '*_aarch64.dmg' macos-arm64
add_download '*_x64.dmg' macos-x64
add_download '*.AppImage' linux-x64-appimage
add_download '*.deb' linux-x64-deb
add_download '*.rpm' linux-x64-rpm
jq -n --arg v "$version" --arg date "$now" --arg notes "$notes_url" \
  --argjson d "$downloads" '{version: $v, pubDate: $date, notesUrl: $notes, downloads: $d}' > "$dir/latest.json"
echo "latest.json: $(jq -r '.downloads | keys | join(", ")' "$dir/latest.json")"
