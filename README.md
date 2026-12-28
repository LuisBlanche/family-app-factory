# Family App Factory

A private, Google-Play-free Android app software factory for building and instantly shipping **3 tiers** of photo (VLM), voice (LLM), and stateful household apps to your family's phones.

## App Tiers

| Tier | Best For | Deploy Time | Example |
| :--- | :--- | :--- | :--- |
| **1. Instant Applet** | Single photo/voice prompt wrapper | Instant (zero APK) | Fridge Chef, Letter Explainer |
| **2. Standalone (`vlm-voice`)** | Home-screen app + Share Sheet (`image/*`) | `git tag vX.Y.Z` | Snap Helper |
| **3. Stateful (`stateful`)** | Shared household records, photo timelines, reminders & structured AI | `git tag vX.Y.Z` | **Plant Care** |

## Structure

- **`gateway/`** — Shared Family AI Gateway & Admin Console (Node.js + Express + Firebase Auth + Firestore):
  - QR device pairing (`familyhub://pair?...`), SHA-256 token hashing, daily AI quota (household CRUD does not burn AI quota)
  - Centralized AI routing (`gemini-flash-lite-latest` with fallback to `gemini-3.1-flash-lite`)
  - `/v1/ai/structured` for schema-driven AI tasks (`identify-plant`, `diagnose-plant`, custom schemas)
  - `/v1/apps/:slug/items` & `/events` for shared household records and before/after photo timelines
- **`android/`** — Native Kotlin + Jetpack Compose Gradle monorepo (zero Google Play Services dependencies):
  - `:core:family-auth` — Signature-protected `ContentProvider` so pairing once in Family Hub unlocks every app automatically.
  - `:core:ai-client` — Gateway client, household CRUD API, structured AI client, and EXIF-aware JPEG/thumbnail compressors.
  - `:core:designsystem` — Accessible Material 3 theme, `SnapAndAskScreen`, `PushToTalkButton`, `StructuredResultCard`, `TtsReadbackBar`, plus v2 stateful components (`FamilyStatusBadge`, `Base64PhotoImage`, `FamilyFilterChips`, `CapturePhotoRow`, `FamilyEventCard`).
  - `:apps:family-hub` — Private Family App Store + Instant Applets runner + QR pairing hub.
  - `:apps:snap-helper` — Starter standalone photo + voice helper with Android Share Sheet support.
  - `:apps:plant-care` — Flagship stateful app: house plant registry, AI species ID, shared watering tracker, local daily WorkManager reminders, and sick-plant photo diagnosis timeline.
- **`templates/vlm-voice/`** & **`templates/stateful-app/`** — Templates used by `./tools/factory create`.
- **`.github/workflows/release-apk.yml`** — Builds all signed APKs on `v*` / `release-*` tags and publishes them to GitHub Releases.

## Common Commands

```bash
# Scaffold a Tier-2 photo + voice app
./tools/factory create bill-reader --name "Bill Reader" --template vlm-voice --emoji "🧾" --accent "#4338CA"

# Scaffold a Tier-3 stateful household app (items + photo timeline + WorkManager)
./tools/factory create pet-log --name "Pet Log" --template stateful --emoji "🐾" --accent "#C2410C"

# Release all apps to every family phone automatically via GitHub Actions
git tag v1.1.0 && git push origin v1.1.0
```
