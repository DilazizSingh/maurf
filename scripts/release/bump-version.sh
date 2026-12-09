#!/usr/bin/env bash
# Sets the app version, adds a CHANGELOG.md section, commits and tags.
# Pushing the tag starts the release workflow (.github/workflows/release.yml).
# Usage: scripts/release/bump-version.sh 1.0.0        (stable)
#        scripts/release/bump-version.sh 1.1.0-beta.1 (beta channel)
set -euo pipefail
cd "$(dirname "$0")/../.."

die() { echo "$*" >&2; exit 1; }
version="${1:-}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] ||
  die "usage: $0 <version>   e.g. 1.0.0 or 1.1.0-beta.1"
tag="v$version"
git diff --quiet && git diff --cached --quiet || die "Commit or stash your changes first."
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "Tag $tag already exists."

# Cargo.toml [workspace.package] is the one source of the version.
cargo_toml="src-tauri/Cargo.toml"
sed -i.bak -E "/^\[workspace\.package\]/,/^\[/ s/^version = \"[^\"]*\"/version = \"$version\"/" "$cargo_toml" && rm "$cargo_toml.bak"
grep -q "^version = \"$version\"" "$cargo_toml" || die "Could not set the version in $cargo_toml"
# Mirrors for the JS tooling and the lockfile, derived from the line above.
sed -i.bak -E "s/^  \"version\": \"[^\"]*\"/  \"version\": \"$version\"/" package.json && rm package.json.bak
cargo update --workspace --offline --manifest-path "$cargo_toml" >/dev/null

# Changelog: commit subjects since the last tag; edit them into user-facing notes.
previous="$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)"
if [ -n "$previous" ]; then
  changes="$(git log --no-merges --pretty='- %s' "$previous..HEAD")"
else
  changes="- First release."
fi
[ -f CHANGELOG.md ] || printf '# Changelog\n\n' > CHANGELOG.md
section="$(printf '## [%s] - %s\n\n%s\n' "$version" "$(date -u +%Y-%m-%d)" "${changes:-- Maintenance release.}")"
SECTION="$section" awk 'done != 1 && /^## \[/ { print ENVIRON["SECTION"] "\n"; done = 1 } { print } END { if (done != 1) print "\n" ENVIRON["SECTION"] }' \
  CHANGELOG.md > CHANGELOG.md.tmp && mv CHANGELOG.md.tmp CHANGELOG.md

if [ -t 0 ] && [ -n "${EDITOR:-}" ]; then
  echo "Opening CHANGELOG.md: these notes become the release notes and the in-app \"What's new\"."
  "$EDITOR" CHANGELOG.md
elif [ -t 0 ]; then
  echo "Edit CHANGELOG.md now if you want, then press Enter (these notes are what users see)."
  read -r _
fi

git add "$cargo_toml" src-tauri/Cargo.lock package.json CHANGELOG.md
git commit -q -m "Release $tag"
git tag -a "$tag" -m "Maurf $version"
echo "Created commit and tag $tag. Publish it with:"
echo "  git push origin HEAD $tag"
