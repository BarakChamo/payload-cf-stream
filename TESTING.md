# Testing report

Latest verification run on 2026-12-03, after adding the video block, `payload-cf-stream/react` and bring-your-own players. The offline suites below were re-run in full on both Payload versions. The live and real-Cloudflare suites were last run on 2026-12-01: the new code makes no new Cloudflare API calls (it builds on the existing playback URLs and local token signing), and the frontend E2E tests need the fake server's HLS fixture, so they skip on real Cloudflare. Setup: macOS, Node 26.13.1, Bun 1.4.5 (installs only), Next 16.4.6 and React 19.3.1.
`dist/` was deleted before the run, so nothing depended on build output. Every step passed (exit 0).

| Suite | Payload 4.0.0-beta.12 | Payload 3.94.2 |
| --- | --- | --- |
| Typecheck (`tsc --noEmit`, strict, includes `examples/`) | ✅ | ✅ |
| Lint (typescript-eslint) | ✅ | n/a |
| Unit (Vitest) | ✅ 150/150 | ✅ 150/150 |
| Integration on SQLite (libsql temp file) | ✅ 84/84 | ✅ 84/84 |
| Integration on MongoDB (`mongodb-memory-server` replica set) | ✅ 84/84 | ✅ 84/84 |
| Integration on Postgres (`embedded-postgres`) | ✅ 84/84 | ✅ 84/84 |
| E2E admin UI and frontend pages (Playwright, fake Stream) | ✅ 17/17 | ✅ 17/17 |
| E2E admin UI against **real Cloudflare** (`E2E_REAL_CLOUDFLARE=1`) | ✅ 8/8 (4 fake-only tests skipped) | ✅ 4/4 (earlier run, before the extra UI tests) |
| Live Cloudflare API (`npm run test:live`) | ✅ 12/12 | n/a (no Payload-version-specific code) |
| Live webhook delivery (`CF_STREAM_LIVE_WEBHOOK_TUNNEL=true`, cloudflared quick tunnel) | ✅ 1/1 | n/a |
| Build (`tsc` declarations + SWC) and `npm pack --dry-run` | ✅ 135 files | n/a |

No database ran in a container. Combined unit and integration coverage of the server code is **91% of statements and 85% of branches** (`src/cloudflare` alone: 96–100% of statements). The admin React components are covered by the E2E suite instead.

After the live and real-Cloudflare E2E runs, the Cloudflare account was checked: **0 videos, 0 signing keys, and no webhook registered** (the account had none before).

## What each suite covers

**Unit** (`test/unit`):
- API client: auth, error unwrapping (including `messages` details), 429/5xx retry with `retry-after`, every endpoint wrapper, and chunked tus uploads.
- tus metadata encoding and chunk-size normalisation.
- RS256 token signing, verified against generated key pairs: PEM and JWK in plain and base64 forms, access rules, the 24-hour TTL cap and input validation.
- Webhook signatures: valid, tampered, stale, malformed and multi-signature cases.
- The admin REST client used by the components (`createPluginApi`): every route, JSON and multipart bodies, error messages.
- The `payload-cf-stream-fake` CLI: start-up, API, clean shutdown.
- URL builders, option validation (including the sync cron), `cfStreamOptionsFromEnv`, plugin jobs wiring (task, schedule, `autoRun` merging with arrays and functions), and customer-code discovery.
- Frontend rendering (`payload-cf-stream/react`):
  - `getStreamSource` for populated docs, playback responses, missing, private and processing videos.
  - Iframe URLs, aspect ratios, and block options.
  - `StreamVideo`, `VideoBlock` and `cfStreamJSXConverters` rendered to HTML, with the default and a custom player.
  - `useStreamSource` in happy-dom: no request for populated docs, fetching by id, browser-side signing through the playback endpoint, 403 and 404 errors, and refreshing tokens that are about to expire.
- The video block config, `cfStreamBlockReferences` on the installed Payload version, the `videoBlock` and `collection.access` options, and duration-based token lifetimes (including the 24-hour cap).

**Integration** (`test/int`) boots a real Payload instance through `handleEndpoints`, so routing, auth and access control are all real. It uses the fake Stream server and covers:
- Video blocks: registration in `config.blocks`, slug references in a blocks field and Lexical, an inline block, and stored defaults. Playback URLs are populated inside blocks and rich text at `depth: 1` (Local API and REST), and signed tokens outlast the video. Real query results are rendered with `VideoBlock` and Lexical's `RichText`.
- Webhook-free status sync: `syncPending()` (settles processing videos, marks vanished ones `error`, skips ready ones, survives API failures, respects `limit`), `POST /sync-pending` access control, the jobs task queued manually, and the `syncPendingTask.cron` shorthand running on its own schedule via the injected `jobs.autoRun`.
- `adoptExisting()`: paginated, idempotent, `creator` filter, never deletes Cloudflare videos.
- Basic and tus uploads, including real `tus-js-client` chunking and browser-style multipart POST.
- Sync to ready, error states and replacing a video (the original survives until the replacement is ready).
- Import by URL.
- Webhooks: valid, invalid and stale signatures, both error-field spellings, unknown videos.
- Settings pushed to Cloudflare *before* the database write: rejected changes abort the update, and changes that came from Cloudflare are not pushed back.
- `afterDelete` clean-up (tolerates a 404, respects delete access).
- Public and signed playback (self-signed tokens and the `/token` fallback, which is never called on plain reads).
- The virtual `playback` field, including through relationships and with `select`.
- Captions and downloads CRUD and validation.
- Server API with and without `req`.
- Options: custom slug, override, disabled mode and slug collisions.
- Owner-scoped access (access functions returning where constraints): owners and admins can use every endpoint, others get 404, replacements of other users' videos are refused, and `POST /sync-pending` only touches documents the caller may update.
- Failure paths: a pending replaced video is deleted along with its document, `deleteFromCloudflare: false`, the document is still deleted (and the failure logged) when Cloudflare fails, and a failed document write rolls back the new Cloudflare video. Also server-API validation, a disabled webhook endpoint without a secret, `access.upload` on imports and replacements, the 10MB caption limit, non-object JSON bodies, and `adoptExisting` pagination.
- The `examples/testing-with-the-fake` example runs as part of this suite.
- Access control on every endpoint, with unreadable videos returning 404 rather than 403.

**E2E** (`test/e2e`) uses the dev app in a real browser:
- The frontend example pages (`examples/frontend`, served under `/examples/…`):
  - Layout blocks render Cloudflare's player with the editor's settings and caption.
  - Rich text renders video blocks through `cfStreamJSXConverters`.
  - The hls.js example player plays real HLS media from the fake server's fixture in a video field, a layout block and rich text, with block settings applied.
  - A private video without a signing key is signed in the browser through the playback endpoint, for both the iframe and the hls.js player.
  - Admin block rows show the selected video's label.
- Upload from the list view, then status polling, the player iframe, the synced sidebar fields, caption upload, MP4 download enablement, the list thumbnail, and delete.
- Resumable tus upload from the create view.
- Import from URL.
- Replacing a video (the original is kept until the replacement is ready, then deleted).
- VTT caption upload and deletion, AI caption generation (on real Cloudflare the audio-less sample must show Cloudflare's "Missing Audio" error), and enabling and removing audio downloads.
- Errors from caption and download actions stay visible through background refreshes.
- Private videos: after `requireSignedURLs` is turned on, the player switches from the video id to a signed token.
- Processing errors from Cloudflare are shown, with no player.
- Pausing and resuming a resumable upload, and cancelling an upload (uploads are held at the network level).
- Posts that reference a video: `playback` URLs at `depth=1`, and the reference shown in the admin.

**Live** (`test/live`) runs against a real Cloudflare account:
- Basic browser upload until the HLS manifest and thumbnail are served.
- tus upload.
- Copy from a public URL until ready.
- Signed URLs: unsigned access returns 401/403, self-signed tokens work, a `block` access rule is denied, and API-minted tokens work.
- Captions: VTT upload, list, read, delete, and **real AI caption generation** (request accepted, processing completes).
- Downloads.
- Webhook read.
- **Real webhook delivery** (`test/live/webhook-delivery.test.ts`, opt-in): Payload is served on a local port, a `cloudflared` quick tunnel exposes it, and the account webhook is registered to the tunnel. A video is then uploaded, and the test asserts that Cloudflare's signed webhook alone moves the document to `ready` (no sync or API polling). The previous webhook is restored afterwards.
- 404 handling.
- `adoptExisting()` + `syncPending()` against the real list API: an untracked video is adopted and settled to `ready` without webhooks.
- The full plugin flow through Payload: upload, sync, public playback, toggling `requireSignedURLs` (pushed to Cloudflare), signed playback, and deleting the document, which removes the video from Cloudflare.

## Findings from live testing (fixed)

- Cloudflare's error `messages` array holds the useful detail (for example "origin must support HEAD/range"). Errors now include it.
- Signed-URL changes take a few seconds to reach Cloudflare's edge. Live tests poll for this; integrators should expect the same delay.
- `POST /stream/copy` needs an origin that supports HEAD or range requests.
- AI caption generation fails with "Missing Audio" (code 10066) for videos without an audio track. That error was being hidden by the admin panel's background refresh; it's now shown and stays visible.
- Cloudflare can't create audio downloads for videos without an audio track; the admin shows its error.
- A basic upload sets Cloudflare's `meta.name` to the file name, so adopted videos take their title from it.
- `POST /sync-pending` refreshed every pending document even when the caller's update access was limited to their own documents. It now applies that constraint.

## Not covered or known limitations

- Port and build-directory collisions with other local dev servers caused intermittent E2E hangs while this was being built. The E2E suite now picks free ports and its own Next.js build directory, and `npm run dev` runs through portless.

- Webhook delivery runs only when opted in (`CF_STREAM_LIVE_WEBHOOK_TUNNEL=true`), because an account has a single webhook URL and the test needs `cloudflared`. Quick-tunnel provisioning is rate-limited (HTTP 429), so the test retries with backoff.
- **AI caption quality** isn't asserted: the fixture audio is a sine tone, so the live test only checks that generation is accepted and finishes (`ready` or `error`).
- **Live streaming (live inputs)** is out of scope for v1.
- **Third-party players** other than hls.js (Video.js, Vidstack, Shaka, dash.js) are documented snippets in `examples/players/README.md`, not tested code. They only consume the same `source.hls` / `source.dash` URLs that the hls.js test exercises.
- The Payload 3 suite runs in a copied workspace (`scripts/test-payload3.sh`) with Payload 3.94.2 installed, rather than through aliasing.
