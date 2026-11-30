# Testing report

Final verification run on 2026-11-30, with the real-Cloudflare E2E and live suites re-run after the last code change. Setup: macOS, Node 26.13.1, Bun 1.4.5 (installs only), Next 16.4.6 and React 19.3.1.
`dist/` was deleted before the run, so nothing depended on build output. Every step passed (exit 0).

| Suite | Payload 4.0.0-beta.12 | Payload 3.94.2 |
| --- | --- | --- |
| Typecheck (`tsc --noEmit`, strict) | ✅ | ✅ |
| Lint (typescript-eslint) | ✅ | n/a |
| Unit (Vitest) | ✅ 82/82 | ✅ 82/82 |
| Integration on SQLite (libsql temp file) | ✅ 61/61 | ✅ 61/61 |
| Integration on MongoDB (`mongodb-memory-server` replica set) | ✅ 61/61 | ✅ 61/61 |
| Integration on Postgres (`embedded-postgres`) | ✅ 61/61 | ✅ 61/61 |
| E2E admin UI (Playwright, fake Stream) | ✅ 4/4 | ✅ 4/4 |
| E2E admin UI against **real Cloudflare** (`E2E_REAL_CLOUDFLARE=1`) | ✅ 4/4 | ✅ 4/4 |
| Live Cloudflare API (`npm run test:live`) | ✅ 12/12 | n/a (no Payload-version-specific code) |
| Live webhook delivery (`CF_STREAM_LIVE_WEBHOOK_TUNNEL=true`, cloudflared quick tunnel) | ✅ 1/1 | n/a |
| Build (`tsc` declarations + SWC) and `npm pack --dry-run` | ✅ 105 files | n/a |

No database ran in a container. Unit test coverage of `src/cloudflare` is **96% statements, 90% branches, 94% functions, 97% lines**. The service, endpoints and hooks are covered by the integration suite, which runs against a real Payload instance rather than mocks.

After the live and real-Cloudflare E2E runs, the Cloudflare account was checked: **0 videos, 0 signing keys, and no webhook registered** (the account had none before).

## What each suite covers

**Unit** (`test/unit`):
- API client: auth, error unwrapping (including `messages` details), 429/5xx retry with `retry-after`, every endpoint wrapper, and chunked tus uploads.
- tus metadata encoding and chunk-size normalisation.
- RS256 token signing, verified against generated key pairs: PEM and JWK in plain and base64 forms, access rules, the 24-hour TTL cap and input validation.
- Webhook signatures: valid, tampered, stale, malformed and multi-signature cases.
- URL builders, option validation (including the sync cron), `cfStreamOptionsFromEnv`, plugin jobs wiring (task, schedule, `autoRun` merging with arrays and functions), and customer-code discovery.

**Integration** (`test/int`) boots a real Payload instance through `handleEndpoints`, so routing, auth and access control are all real. It uses the fake Stream server and covers:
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
- Access control on every endpoint, with unreadable videos returning 404 rather than 403.

**E2E** (`test/e2e`) uses the dev app in a real browser:
- Upload from the list view, then status polling, the player iframe, the synced sidebar fields, caption upload, MP4 download enablement, the list thumbnail, and delete.
- Resumable tus upload from the create view.
- Import from URL.
- Posts that reference a video.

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

## Not covered or known limitations

- Webhook delivery runs only when opted in (`CF_STREAM_LIVE_WEBHOOK_TUNNEL=true`), because an account has a single webhook URL and the test needs `cloudflared`. Quick-tunnel provisioning is rate-limited (HTTP 429), so the test retries with backoff.
- **AI caption quality** isn't asserted: the fixture audio is a sine tone, so the live test only checks that generation is accepted and finishes (`ready` or `error`).
- **Live streaming (live inputs)** is out of scope for v1.
- The Payload 3 suite runs in a copied workspace (`scripts/test-payload3.sh`) with Payload 3.94.2 installed, rather than through aliasing.
