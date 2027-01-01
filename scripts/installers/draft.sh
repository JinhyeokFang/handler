#!/bin/bash
set -euo pipefail
folder=${1:?usage: GH_REPO=owner/name bash scripts/installers/draft.sh <folder with the release files>}
here=$(cd "$(dirname "$0")" && pwd)
export GH_REPO=${GH_REPO:-${GITHUB_REPOSITORY:?set GH_REPO=owner/name}}
version=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$here/../../package.json")
tag=v$version
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stop() { echo "$*" >&2; exit 1; }

sed "s/{version}/$version/g" "$here/release-notes.md" >"$work/notes.md"
touch "$work/SHA256SUMS"
gh api "repos/$GH_REPO/releases?per_page=100" >"$work/releases.json"
read -r state target <<<"$(node -p 'const found = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).find((each) => each.tag_name === process.argv[2]); found ? `${found.draft ? "draft" : "published"} ${found.target_commitish}` : "none -"' "$work/releases.json" "$tag")"
node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).filter((each) => each.tag_name === process.argv[2]).flatMap(({ assets }) => assets.map(({ name }) => name)).join("\n")' "$work/releases.json" "$tag" >"$work/there"
[ "$state" != published ] || stop "$tag is already published, so its files are left alone"

if [ -n "${GITHUB_SHA:-}" ]; then
  if [ "$state" = none ]; then
    gh release create "$tag" --draft --title "Handler $version" --notes-file "$work/notes.md" --target "$GITHUB_SHA"
  elif [ "$target" != "$GITHUB_SHA" ]; then
    echo "The draft was made from $target. Its files are replaced with ones from $GITHUB_SHA."
    while IFS= read -r name; do [ -z "$name" ] || gh release delete-asset "$tag" "$name" --yes; done <"$work/there"
    : >"$work/there"
  fi
  [ "$state" = none ] || gh release edit "$tag" --draft --title "Handler $version" --notes-file "$work/notes.md" --target "$GITHUB_SHA"
else
  [ "$state" = draft ] || stop "There is no draft for $tag yet. The release workflow makes it from the tag."
  [ -z "$(git -C "$here" status --porcelain)" ] || stop "This folder has changes that aren't committed, so its files may not match the draft"
  [ "$(git -C "$here" rev-parse 'HEAD^{tree}')" = "$(gh api "repos/$GH_REPO/commits/$target" --jq .commit.tree.sha)" ] || stop "This folder is not the code the draft was made from ($target)"
fi
if grep -qx SHA256SUMS "$work/there"; then gh release download "$tag" --pattern SHA256SUMS --dir "$work" --clobber; fi

cd "$folder"
files=()
for file in *; do if [ -f "$file" ] && [ "$file" != SHA256SUMS ]; then files+=("$file"); fi; done
[ ${#files[@]} -gt 0 ] || stop "no files in $folder"
shasum -a 256 "${files[@]}" >"$work/new"
awk 'NR == FNR { made[$2]; next } !($2 in made)' "$work/new" "$work/SHA256SUMS" >"$work/kept"
sort -k2 "$work/kept" "$work/new" >"$work/SHA256SUMS"
gh release upload "$tag" --clobber "${files[@]}" "$work/SHA256SUMS"
cat "$work/SHA256SUMS"
