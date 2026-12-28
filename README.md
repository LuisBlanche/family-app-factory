# Family App Factory

A private, Google-Play-free Android app software factory for building and instantly shipping photo (VLM) and voice (LLM) helper apps to your family's phones.

## Structure

- **`gateway/`** — Shared Family AI Gateway & Admin Console (Node.js + Express + Firebase Auth + Firestore). Holds LLM/VLM API keys centrally, pairs phones via one-scan QR codes, enforces per-phone daily quotas, and serves the live catalog + instant applets.
- **`android/`** — Native Kotlin + Jetpack Compose Gradle monorepo (zero Google Play Services dependencies):
  - `:core:family-auth` — Signature-protected `ContentProvider` so pairing once in Family Hub unlocks every app automatically.
  - `:core:ai-client` — Gateway client, structured JSON models, and EXIF-aware JPEG compressor.
  - `:core:designsystem` — Accessible Material 3 theme, `SnapAndAskScreen`, `PushToTalkButton`, `StructuredResultCard`, and `TtsReadbackBar`.
  - `:apps:family-hub` — Private Family App Store + Instant Applets runner + QR pairing hub.
  - `:apps:snap-helper` — Starter standalone photo + voice helper with Android Share-sheet support.
- **`templates/vlm-voice/`** — App template used by `./tools/factory create`.
- **`tools/factory`** — Factory CLI for keystore generation, app scaffolding, and `catalog.json` checksum manifests.
- **`.github/workflows/release-apk.yml`** — Builds signed APKs and publishes them to GitHub Releases.

## Common Commands

```bash
# Generate the shared Family Signing Key (run once; back up .secrets/family-release.jks!)
./tools/factory init-keystore

# Spin up a new standalone Android app in seconds
./tools/factory create plant-buddy --name "Plant Buddy" --emoji "🌿" --accent "#15803D" --prompts "Identify plant,Care tips,Watering schedule"

# Build signed release APKs locally
cd android && gradle :apps:family-hub:assembleRelease :apps:snap-helper:assembleRelease --no-daemon

# Check gateway locally
cd gateway && bun install && bun run build && node --check server.js
```
