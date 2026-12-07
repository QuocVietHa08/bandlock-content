# BandLock content

IELTS practice questions and tasks for BandLock, a macOS focus app. The app ships a small starter set and downloads the packs listed in `manifest.json` from this repo, so new questions reach users without an app update.

## Layout

```
manifest.json        generated: pack list with sha256, size and count
packs/*.json         one file per pack
scripts/build.mjs    validates every pack and writes manifest.json
```

A pack is one of two types, detected from its keys:

- **items** (`skills`, `kinds`, `items`): multiple-choice questions for vocabulary, grammar and reading.
- **tasks** (`writing`, `speaking`): open writing and speaking tasks.

The field formats match `Resources/IELTSItems.json` and `Resources/IELTSTasks.json` in the app.

## Adding or changing questions

1. Edit or add a file in `packs/`. Ids must be unique across all packs.
2. Run `node scripts/build.mjs`. It checks every pack (answers point at a real choice, bands are 4–9 in half steps, no repeated ids or choices) and bumps the manifest version when anything changed.
3. Commit `packs/` and `manifest.json` together and push to `main`.

CI runs `node scripts/build.mjs --check` on every push and fails if a pack is invalid or the manifest is stale.

## How the app reads it

The app fetches `manifest.json` from `https://raw.githubusercontent.com/QuocVietHa08/bandlock-content/main/` at most twice a day, downloads only packs whose sha256 changed, checks each file's hash and format, and keeps them in its data folder. Questions with the same id as a bundled one replace it. If the network is down it keeps using the last good copy.

## Sources

See [CREDITS.md](CREDITS.md). Only add material whose licence allows use in a commercial app, and record its source and licence there.
