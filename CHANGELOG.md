# Changelog

## Unreleased

### Features

- **Video block** (`cfStreamVideoBlock()`) for layout builders and Lexical rich text: a video, an optional caption and player settings (autoplay, muted, loop, controls, start time, aspect ratio, default captions). Block rows in the admin show the video's thumbnail and title.
  - `videoBlock: true` registers it in `config.blocks`. Reference it by slug with `cfStreamBlockReferences()` (the right shape for Payload 3 and 4) or `BlocksFeature({ blocks: ['cfStreamVideo'] })`.
- **`payload-cf-stream/react`** renders videos in any React app, in Server or Client Components:
  - `StreamVideo` for video fields, `VideoBlock` for blocks and `cfStreamJSXConverters()` for rich text. The default is Cloudflare's iframe player, with no client-side JavaScript.
  - **Any player:** pass a `player` component that receives `{ source, options, title }`, where `source` has plain `hls`, `dash`, `iframe` and `poster` URLs. There's no player abstraction to learn and no player dependency. See `examples/players` for hls.js, native video, Video.js, Vidstack, Shaka, dash.js and mobile apps.
  - `getStreamSource()` and the `useStreamSource()` hook. Unpopulated videos, and private videos the server couldn't sign, are fetched in the browser with the visitor's session.
- **Tokens outlast the video:** signed playback tokens now last at least `duration × 2 + 10 minutes` (capped at 24 hours), so they never expire mid-playback. Configure with `playback.coverDuration`; an explicit `expiresIn` still wins.
- **`collection.access`:** pass access functions for the videos collection directly. The default is unchanged (Payload's: logged-in users only); set `{ read: () => true }` to show videos to visitors of a public site.
- The fake Stream server can serve real HLS media (`hlsFixtureDir`, or `--hls-fixture` in the CLI), so players can be tested against it.

## 0.1.2-beta.0 (2026-12-01)

- Releases are now published from GitHub Actions with npm trusted publishing, so each version carries a verified [provenance statement](https://docs.npmjs.com/generating-provenance-statements) linking it to its source commit and build.

## 0.1.1 (2026-12-02)

- First release on npm: `npm install payload-cf-stream`.
- The package now exports `payload-cf-stream/package.json`, so tools can read its version.

## 0.1.0 (2026-12-01)

Initial release.

### Features

- `cfStreamPlugin()` for Payload CMS **3 (≥3.94)** and **4 (beta)**, from a single package.
- A `cf-stream-videos` collection backed by Cloudflare Stream. Status, duration, dimensions, size, error details, captions and downloads are mirrored onto each document.
- Direct creator uploads from the browser: basic POST for files ≤200 MB and resumable **tus** uploads above that (configurable threshold and chunk size).
- Import by URL (`/stream/copy`) and server-side uploads (`getCFStream(payload).uploadFile()`).
- Playback URLs (HLS, DASH, iframe, watch, thumbnail, MP4) through a virtual `playback` field and a `GET /:id/playback` endpoint.
- Signed URLs: per-video `requireSignedURLs`, local RS256 self-signing (PEM or JWK, plain or base64), a fallback to Cloudflare's `/token` API, access rules, and an `access.playback` hook.
- Webhooks (optional): HMAC-SHA256 verification with a clock-skew tolerance, and support for both documented error-field spellings.
- Webhook-free status sync: `syncPending()`, `POST /sync-pending`, and an opt-in `cfStreamSyncPending` Payload jobs task with a configurable cron (`syncPendingTask.cron` or `CLOUDFLARE_STREAM_SYNC_CRON`), queue and autoRun. Videos that vanished from Cloudflare are marked `error`.
- `adoptExisting()`: create documents for videos already in a Cloudflare account (paginated, idempotent, optional `creator` filter).
- Two-way sync: edits to signed URLs, allowed origins, poster position, title and `meta` are pushed to Cloudflare *before* the database write, so a Cloudflare error aborts the update on every adapter.
- Deleting a document deletes its Cloudflare video. Replacing a video keeps the original until the replacement is ready.
- Admin UI:
  - uploader with progress, pause, resume and cancel
  - live status with polling (works without webhooks)
  - embedded player
  - "Replace video"
  - caption manager (upload `.vtt`, AI generation, delete)
  - downloads panel (MP4 and audio)
  - list thumbnails
  - list-view upload and import
- `cfStreamVideoField()` relationship helper, plus `cfStreamOptionsFromEnv()`.
- Full configuration surface:
  - `apiBaseUrl` and `deliveryBaseUrl` (custom or regional hosts)
  - customer-code auto-discovery
  - watermark, default poster, scheduled deletion and max duration
  - upload URL expiry and creator
- `payload-cf-stream/cloudflare`: framework-agnostic client, URL builders, token signing and webhook verification.
- `examples/`: type-checked examples (basic, private videos, webhook-free sync, frontend players, custom uploads, server scripts, testing with the fake).
- Caption and download errors (e.g. Cloudflare's "Missing Audio" for AI captions) stay visible in the admin instead of being cleared by background refreshes.
- Fake server: `publicUrl` option (`--public-url`, `CF_STREAM_FAKE_PUBLIC_URL`) and `PORT` support, for running behind proxies such as portless.
- Network failures reaching Cloudflare are retried for idempotent requests and reported as `CloudflareStreamError` (HTTP 502 from endpoints) instead of a generic 500.
- `WEBHOOK_SIGNATURE_HEADER` exported from `payload-cf-stream/cloudflare`.
- `POST /sync-pending` only refreshes documents the caller may update (respects where-constraint access).
- `payload-cf-stream/testing` and the `payload-cf-stream-fake` CLI: an in-memory Cloudflare Stream emulator for local development and tests.
