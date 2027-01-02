# Releasing

For maintainers. A release has files for macOS, Windows, and Linux, a server bundle, and `SHA256SUMS`. GitHub builds the Windows, Linux, and server files. The macOS files are built on a Mac.

## 1. Prepare

1. Set the new version in `package.json`, in every `packages/*/package.json` (also where they name each other), and in `HANDLER_VERSION` in `packages/shared/src/protocol.ts`. Then run `npm install --package-lock-only`. `npm run check:rules` fails if `HANDLER_VERSION` and `package.json` have different versions.
2. In `CHANGELOG.md`, move what is under “Unreleased” to a heading with the version and the date.
3. Read `scripts/installers/release-notes.md`. It becomes the text of the release, with `{version}` filled in.
4. Merge this into `main` and wait for CI.

To try the release workflow without a tag, push the commit to the `ci/release` branch. It makes a draft in the same way.

## 2. Tag

```sh
git switch main && git pull
git tag v<version>
git push origin v<version>
```

`.github/workflows/release.yml` stops if the tag and `package.json` have different versions. Otherwise it builds the files, installs, opens, and removes them on Windows and Linux, and puts them in a draft release. Tags that start with `v` can’t be moved or deleted after they are pushed.

## 3. Add the macOS files

On a Mac, in a clean checkout of the tag without a `.env` file:

```sh
npm ci
node scripts/installers/mac.mjs
GH_REPO=jinhyeokfang/handler bash scripts/installers/draft.sh dist-release
```

`mac.mjs` writes a dmg and a zip for each processor to `dist-release`. `draft.sh` adds them to the draft and updates `SHA256SUMS`. It refuses if the folder has uncommitted changes, if its code differs from the code of the draft, or if the release is already published.

If the workflow runs again from another commit, it replaces every file in the draft. Build and add the macOS files again after that.

## 4. Check and publish

1. Compare the files in the draft with the table in `release-notes.md`.
2. Download them and run `shasum -a 256 -c SHA256SUMS`.
3. Open the app from the dmg on a Mac.
4. Publish the draft: `gh release edit v<version> --draft=false`.

Don’t rename the files. The app looks for these names when it updates itself.

- `Handler-<version>-mac-<arm64|x64>.zip`
- `Handler-<version>-windows-<arm64|x64>.zip`
- `Handler-<version>-linux-<arm64|x64>.AppImage`
