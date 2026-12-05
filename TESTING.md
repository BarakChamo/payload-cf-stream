# Testing report

## Running the suites

```bash
npm run test:unit                          # pure modules, no Payload
TEST_DB=sqlite npm run test:int            # real Payload + a fake provider; sqlite | mongodb | postgres
TEST_PROVIDER=mux npm run test:int         # provider for the provider-neutral suites: cloudflare (default) | mux | bunny
VIDEO_PROVIDER=bunny npm run test:e2e      # Playwright; starts the dev app against that provider's fake (default cloudflare)
E2E_REAL_PROVIDER=1 npm run test:e2e       # the same against the account in .env
npm run test:live                          # real provider APIs, each opt-in when its credentials are in .env
scripts/test-payload3.sh all               # typecheck, unit, int on 3 databases and E2E against Payload 3 (honours TEST_PROVIDER / VIDEO_PROVIDER)
npm run build && npm run check:dist        # no provider SDK in dist/, install-size budget
```

No database runs in a container: SQLite uses a temp file, MongoDB `mongodb-memory-server`, Postgres `embedded-postgres`. The fakes are in-process HTTP servers on free ports. Bun is used for installs only; everything runs on Node.

## How the suites are organised

- `test/unit`: provider-neutral units (options, registry and capability validation, env builder, frontend sources and components, the admin REST client, the chunked uploader, CLI arguments, migration mapping, the dist/size checks). `test/unit/cloudflare`: the Cloudflare REST client, signing, tus, URL builders, webhooks, options and mapping, and the fake's public URLs.
- `test/int`: provider-neutral integration suites. They run against whichever provider `TEST_PROVIDER` selects and skip features its `capabilities` don't support (`CAPABILITIES` in `test/helpers/payload.ts`, with `it.skipIf` / `describe.skipIf`). They talk to the fake only through the shared `FakeProviderServer` methods (`addAsset`, `setStatus`, `simulateUpload`, `removeAsset`, `hasAsset`, `buildWebhook`, `webhookOptions`, `localSigningOptions`, `requests`). `test/int/provider-registry.test.ts` uses an in-memory stub provider (`test/helpers/stubProvider.ts`) next to the test provider, for several providers at once, capability gating, webhook routing, provider endpoints and the upload → asset flow.
- `test/int/cloudflare`: Cloudflare-only behaviour (upload URLs and tus, token claims and the `/token` fallback, Cloudflare webhook payloads, what reaches the Stream API, `adoptExisting` paging) and the `payload-cf-stream` migration (copy and in place). They always use the Cloudflare fake (`setupCloudflarePayload`).
- `test/int/mux`, `test/unit/mux`: Mux-only behaviour (the upload → asset two-step through webhooks and sync, linking by `uploadId`/`passthrough`, playback ID swaps for signed playback, per-audience tokens, captions fetched from the signed caption-source URL, static renditions, paging, the REST client, signing and webhook verification). They use `setupMuxPayload`.
- `test/int/bunny`, `test/unit/bunny`: Bunny-only behaviour (create-then-tus with signed headers, webhook → refetch with `EventId` dedupe and stale rejection, library-wide signing in documents and URLs, base64 caption upload, transcription, MP4 fallback URLs, paging, replace as new video + delete; the tus signature, embed token, CDN token checked against vectors from Bunny's reference implementation, and both status tables). They use `setupBunnyPayload`.
- `test/e2e`: the admin UI and the frontend example pages in a real browser, against the dev app. The fake is driven over HTTP with `POST /__fake/assets/:id/status`, which every fake answers.
- `test/live`: opt-in, against real accounts: Cloudflare (`CLOUDFLARE_*`), Mux (`MUX_TOKEN_ID`/`MUX_TOKEN_SECRET`) and Bunny (`BUNNY_STREAM_*`). Each suite tags what it creates and removes it; `npm run cleanup:live`, `cleanup:live:mux` and `cleanup:live:bunny` delete leftovers.
  - If your network returns fake or poisoned DNS answers for a provider (some VPNs, fake-IP proxies and filtering resolvers do; requests then hang or reset although the provider is reachable), set `VIDEO_LIVE_DNS_OVER_HTTPS=true`. The live tests then resolve hostnames over DNS-over-HTTPS (`test/helpers/dns-over-https.ts`; `VIDEO_LIVE_DNS_OVER_HTTPS_URL` picks the server). It only affects the test process.

## Adding a provider to the test harness

1. **Fake.** Add `src/testing/<provider>.ts` with a class that implements `FakeProviderServer` (`src/testing/types.ts`): start/stop, `providerOptions` for the provider factory, the neutral test controls, the `POST /__fake/assets/:id/status` route, and `hlsFixtureDir` support so real players can play the shared HLS fixture. Export it from `src/exports/testing.ts`.
2. **Register it** in `FAKE_PROVIDERS` (`src/testing/index.ts`): `create`, `optionsForUrl` and `provider` (the factory pointed at the fake). From then on:
   - `TEST_PROVIDER=<id> npm run test:int` runs every provider-neutral suite against it,
   - `npx payload-video-streaming-fake --provider <id>` starts it,
   - `VIDEO_PROVIDER=<id> npm run dev` (and `npm run test:e2e`) use it in the dev app. Add a credentials check for the provider to `hasCredentials` in `scripts/dev.ts`, so the real account is used when `.env` has one.
3. **CI.** Add the id to the `provider` axes of the `test` and `e2e` jobs in `.github/workflows/ci.yml`.
4. **Provider-specific suites** go in `test/int/<provider>/` and `test/unit/<provider>/`.

## Latest verification run

Run locally on 2026-12-05 for 0.6.1 (the tooling change: oxfmt, oxlint with the full preset, knip, rumdl). Every provider-neutral integration and E2E suite ran against each provider's fake, on SQLite. CI runs the integration suites on SQLite, MongoDB and Postgres for every provider and both Payload versions, and they passed for the same code. Live rows give their own dates. Setup: macOS, Node 26.13.1, Bun 1.4.5 (installs only), Next 16.4.6 and React 19.3.1. Every step passed (exit 0).

| Suite | Payload 4.0.0-beta.12 | Payload 3.94.2 |
| --- | --- | --- |
| Typecheck (`tsc --noEmit`, strict, includes `examples/`; `src/` again with the build config) | ✅ | ✅ |
| Format, lint, Markdown, unused code (`oxfmt --check`, `oxlint` type-aware, `rumdl`, `knip`) | ✅ | n/a |
| Unit (Vitest) | ✅ 478 passed, 1 skipped | ✅ |
| Integration, `TEST_PROVIDER=cloudflare` | ✅ 268 passed, 8 skipped | ✅ 268 passed, 8 skipped |
| Integration, `TEST_PROVIDER=mux` | ✅ 265 passed, 11 skipped | CI ✅ |
| Integration, `TEST_PROVIDER=bunny` | ✅ 255 passed, 21 skipped (provider-specific tests of the other providers) | CI ✅ |
| E2E admin UI, upload flows and frontend pages, `VIDEO_PROVIDER=cloudflare` (logged-out visitors: no autoLogin) | ✅ 35 passed (other providers' tests and the real-account playback tests skipped) | ✅ 35 passed |
| E2E, `VIDEO_PROVIDER=mux` | ✅ 35 passed | CI ✅ |
| E2E, `VIDEO_PROVIDER=bunny` | ✅ 32 passed | CI ✅ |
| E2E admin UI and real playback against **real Bunny Stream** (`E2E_REAL_PROVIDER=1 VIDEO_PROVIDER=bunny`) | ✅ 11 passed, 10 skipped (fake-only controls) on 2026-12-04 | n/a |
| E2E against **real Mux** (`E2E_REAL_PROVIDER=1 VIDEO_PROVIDER=mux`, test assets) | ✅ 10 passed, 11 skipped (fake-only controls, Bunny-only player) on 2026-12-04 | n/a |
| E2E admin UI against **real Cloudflare** (`E2E_REAL_PROVIDER=1`) | not re-run since the rename (last: ✅ 8/8 as `payload-cf-stream`) | not re-run |
| Live Cloudflare API (`test/live/live.test.ts`) | ✅ 14/14 on 2026-12-04 across two runs (the server-upload and tus `meta` tests, then the plugin end-to-end test after signing became a provider setting); cleanup left 0 videos | n/a |
| Live Mux API (`test/live/mux.test.ts`, with `VIDEO_LIVE_VTT_URL` set) | ✅ 6/6 on 2026-12-03 (test assets; cleanup left 0 assets) | n/a |
| Live Bunny API (`test/live/bunny.test.ts`, with `VIDEO_LIVE_DNS_OVER_HTTPS=true` on the test machine's network) | ✅ 7/7 on 2026-12-04 (Premium encoding on; cleanup left 0 videos); ✅ 9/9 on 2026-12-05 with embed view and CDN token authentication on (signed player, playlist, segments and thumbnail; unsigned and expired URLs refused; `token_ignore_params`) | n/a |
| Bulk upload from the videos list against **real** Cloudflare, Mux and Bunny (`E2E_REAL_PROVIDER=1 … -g "several files"`) | ✅ 1/1 each on 2026-12-04; all three accounts back to 0 videos afterwards | n/a |
| Posters and storyboards against **real** Cloudflare, Mux and Bunny (`test/live/posters.test.ts`) | ✅ 3/3 on 2026-12-04 (GIF/WebP clips, frame URLs, poster parameters, Cloudflare's generated and Mux's own storyboards, Bunny thumbnail choice and image thumbnails); accounts back to 0 videos | n/a |
| Real webhook delivery, **Cloudflare** (`test/live/webhook-delivery.test.ts`) | ✅ 1/1 on 2026-12-04 (account webhook restored to none afterwards) | n/a |
| Real webhook delivery, **Mux** (`test/live/webhook-delivery-mux.test.ts`, dashboard-registered URL) | ✅ 1/1 on 2026-12-04 (ready about 10 s after upload, from the webhook alone) | n/a |
| Real webhook delivery, **Bunny** (`test/live/webhook-delivery-bunny.test.ts`, dashboard-registered URL, signed with the Read-Only API key) | ✅ 1/1 on 2026-12-04 (ready about 2 min after upload, from the webhook alone) | n/a |
| Watermarks against **real** Cloudflare and Mux (`npm run test:live -- -t watermark`) | ✅ 2/2 on 2026-12-05: a Cloudflare profile created from an image URL and reported on the encoded video, a Mux overlay input kept on the upload and the asset ready; profiles and videos deleted afterwards. Bunny not run: its watermark is a library-wide setting the suite doesn't change | n/a |
| Orphan cleanup against **real** Cloudflare, Mux and Bunny (`test/live/orphans-<provider>.test.ts`, filtered by a creator unique to the run) | ✅ 3/3 each on 2026-12-05 (dry run first found nothing; then the unreferenced video was listed, deleted, and a recorded failed delete retried); accounts left with 0 test videos | n/a |
| Viewing stats end to end against **real** Cloudflare, Mux and Bunny (`npm run live:stats`: import, three WebKit playback sessions each, poll `stats()`) | ✅ on 2026-12-04: Cloudflare 60 s delivered; Bunny 3 views, 28 s; Mux 2 views, 2 unique viewers, 66 s, with retention; all within six minutes; test videos deleted | n/a |
| Whole live suite after the 0.6.1 refactor (`npm run test:live`: Cloudflare, Mux and Bunny APIs, the plugin end to end, uploads, posters, watermarks, audio tracks, orphan cleanup; Bunny with token authentication on) | ✅ on 2026-12-05: 48 tests (44 passed, 4 webhook-delivery tests skipped without a tunnel) after two test fixes (the Mux watermark test in its own file, one Payload setup per file; the Bunny poster check compares the URL path now that it carries a token); accounts left with 0 videos | n/a |
| Build (`tsc` declarations + SWC) and `npm run check:dist` | ✅ 1052.3 kB unpacked (budget 1.3 MB; JavaScript without comments or whitespace, names kept); no `cloudflare` or `@mux/ts` reference in `dist/` | n/a |

No database ran in a container. Coverage was last measured before the multi-provider work (91% of statements, 85% of branches of the server code); the admin React components are covered by the E2E suite instead.

**Real accounts, 2026-12-03/04.** The Mux and Bunny live suites and E2E runs found and fixed:

- The admin could show "This document has no video yet" after a fast replacement (Mux).
- `HlsJsPlayer` skipped hls.js in Chrome, which now reports native HLS support.
- The Bunny player.js example could miss the player's one-time `ready` message.

They also showed Bunny's slow standard encoding queue and its "Block direct URL file access" behaviour, both now documented. Real-provider E2E runs only see the selected provider's account (`playwright.config.ts` blanks the others), and `test/e2e/real-playback.e2e.ts` checks that real HLS playlists and segments load. Playwright's Chromium can't decode H.264, so it doesn't check decoding. During one run before that isolation existed, four test videos went to the Cloudflare account instead of Bunny; they were deleted on 2026-12-04.

After the earlier live and real-Cloudflare E2E runs (before the rename), the Cloudflare account was checked: **0 videos, 0 signing keys, and no webhook registered** (the account had none before).

## What each suite covers

**Unit** (`test/unit`):

- API client: auth, error unwrapping (including `messages` details), 429/5xx retry with `retry-after`, every endpoint wrapper, and chunked tus uploads.
- tus metadata encoding and chunk-size normalisation.
- RS256 token signing, verified against generated key pairs: PEM and JWK in plain and base64 forms, access rules, the 24-hour TTL cap and input validation.
- Webhook signatures: valid, tampered, stale, malformed and multi-signature cases.
- The admin REST client used by the components (`createPluginApi`): every route, JSON and multipart bodies, error messages.
- The `payload-video-streaming-fake` CLI (start-up, API, clean shutdown) and the CLI argument parsing for `fake` and `migrate-cf-stream`.
- The provider registry: capability declarations must match implemented methods, duplicate ids, `defaultProvider`, 501s for unknown providers and unsupported features.
- `videoOptionsFromEnv`: providers from `CLOUDFLARE_*`, the core `VIDEO_*` variables and their old fallbacks, overrides.
- The `put-chunked` uploader (`ChunkedUpload`): Content-Range chunks, server-acknowledged ranges, errors, pause and resume.
- `payload-cf-stream` migration mapping, and the `check:dist` logic (forbidden imports, size budget).
- URL builders, option validation (core and `cloudflareStream`, including the sync cron), `cloudflareOptionsFromEnv`, Cloudflare state mapping, plugin jobs wiring (task, schedule, `autoRun` merging with arrays and functions), and customer-code discovery.
- Frontend rendering (`payload-video-streaming/react`):
  - `getVideoSource` for populated docs, playback responses, missing, private and processing videos.
  - Iframe URLs (per-provider option table), aspect ratios, and block options.
  - `Video`, `VideoBlock` and `videoJSXConverters` rendered to HTML, with the default and a custom player.
  - `useVideoSource` in happy-dom: no request for populated docs, fetching by id, browser-side signing through the playback endpoint, 403 and 404 errors, and refreshing tokens that are about to expire.
- The video block config, `videoBlockReferences` on the installed Payload version, the `videoBlock` and `collection.access` options, and duration-based token lifetimes (including the 24-hour cap).

**Integration** (`test/int`) boots a real Payload instance through `handleEndpoints`, so routing, auth and access control are all real. It uses the fake of the selected provider and covers:

- Video blocks: registration in `config.blocks`, slug references in a blocks field and Lexical, an inline block, and stored defaults. Playback URLs are populated inside blocks and rich text at `depth: 1` (Local API and REST), and signed tokens outlast the video. Real query results are rendered with `VideoBlock` and Lexical's `RichText`.
- Webhook-free status sync: `syncPending()` (settles processing videos, marks vanished ones `error`, skips ready ones, survives API failures, respects `limit`), `POST /sync-pending` access control, the jobs task queued manually, and the `syncPendingTask.cron` shorthand running on its own schedule via the injected `jobs.autoRun`.
- `adoptExisting()`: paginated, idempotent, `creator` filter, never deletes provider assets.
- `cleanupOrphans()` (`test/int/orphans.test.ts`): a dry run by default; references by `assetId`, `replacedAssetId` and (Mux) pending upload id; the grace period; the creator filter per run, from `orphans.creator` and from a constant `upload.creator`; failed deletes recorded from `afterDelete` and retried whatever their age or creator, kept while deletes keep failing, forgotten when gone or referenced again; paging past 1,000 videos; the jobs task (report-only); and the `orphans` CLI command.
- Several providers at once (with a stub provider): per-provider uploads and webhook routing, duplicate webhook deliveries, 501s for missing capabilities, provider endpoints, and resolving pending uploads to assets.
- Migration from `payload-cf-stream`: copy (dry run, field mapping, idempotency, `idMap`) and in place (status taken from the stored payload), on every database.
- Basic and tus uploads, including real `tus-js-client` chunking and browser-style multipart POST.
- Sync to ready, error states and replacing a video (the original survives until the replacement is ready).
- Import by URL.
- Webhooks: valid, invalid and stale signatures, both error-field spellings, unknown videos.
- Settings pushed to the provider *before* the database write: rejected changes abort the update, changes that came from the provider are not pushed back, and a poster time set before the duration is known is applied when the video is ready.
- `afterDelete` clean-up (tolerates a 404, respects delete access).
- Public and signed playback (self-signed tokens and the `/token` fallback, which is never called on plain reads).
- The virtual `playback` field, including through relationships and with `select`.
- Captions and downloads CRUD and validation.
- Audio tracks (`test/int/audio-tracks.test.ts`, every provider): adding from a URL or an upload collection file (its absolute URL reaches the provider), status to ready, rename, Cloudflare's default rules, delete, unique names, validation and access; `501` on Bunny.
- Server API with and without `req`.
- Options: custom slug, override, disabled mode and slug collisions.
- Owner-scoped access (access functions returning where constraints): owners and admins can use every endpoint, others get 404, replacements of other users' videos are refused, and `POST /sync-pending` only touches documents the caller may update.
- Failure paths: a pending replaced video is deleted along with its document, `deleteFromProvider: false`, the document is still deleted (and the failure logged) when the provider fails, a failed document write rolls back the new asset, the same asset can't be tracked twice, and documents whose provider is no longer configured answer 501. Also server-API validation, a disabled webhook endpoint without a secret, `access.upload` on imports and replacements, the 10MB caption limit, non-object JSON bodies, and `adoptExisting` pagination.
- The `examples/testing-with-the-fake` example runs as part of this suite.
- Access control on every endpoint, with unreadable videos returning 404 rather than 403.

**E2E** (`test/e2e`) uses the dev app in a real browser:

- The frontend example pages (`examples/frontend`, served under `/examples/…`):
  - Layout blocks render the provider's player with the editor's settings and caption.
  - Rich text renders video blocks through `videoJSXConverters`.
  - The hls.js example player plays real HLS media from the fake server's fixture in a video field, a layout block and rich text, with block settings applied.
  - A private video without a signing key is signed in the browser through the playback endpoint, for both the iframe and the hls.js player.
  - Admin block rows show the selected video's label.
- Upload from the list view, then status polling, the player iframe, the synced sidebar fields, caption upload, MP4 download enablement, the list thumbnail, and delete.
- Resumable tus upload from the create view.
- Import from URL.
- Replacing a video (the original is kept until the replacement is ready, then deleted).
- VTT caption upload and deletion, AI caption generation (on real Cloudflare the audio-less sample must show Cloudflare's "Missing Audio" error), and enabling and removing audio downloads.
- Errors from caption and download actions stay visible through background refreshes.
- The Audio tracks panel: adding tracks from a URL and from an uploaded file, polling to ready, rename, making a track the default (Cloudflare: no Delete on the default track), delete; no panel on Bunny.
- Private videos: after `signedPlayback` is turned on, the player switches from the video id to a signed token.
- Processing errors from the provider are shown, with no player.
- Pausing and resuming a resumable upload, and cancelling an upload (uploads are held at the network level).
- Posts that reference a video: `playback` URLs at `depth=1`, and the reference shown in the admin.

**Live** (`test/live`) runs against a real Cloudflare account:

- Basic browser upload until the HLS manifest and thumbnail are served.
- tus upload.
- Copy from a public URL until ready.
- Signed URLs: unsigned access returns 401/403, self-signed tokens work, a `block` access rule is denied, and API-minted tokens work.
- Captions: VTT upload, list, read, delete, and **real AI caption generation** (request accepted, processing completes).
- Downloads.
- Audio tracks: added from a public URL until ready, listed by label in the HLS manifest, renamed, made the default (marked `DEFAULT=YES` in the manifest), the default refusing deletion, deleted. Mux's suite does the same with a language, and checks the renamed track in the manifest.
- Webhook read.
- **Real webhook delivery** (`test/live/webhook-delivery.test.ts`, opt-in): Payload is served on a local port, exposed by a `cloudflared` quick tunnel (or an existing public URL: `VIDEO_LIVE_WEBHOOK_PUBLIC_URL` + `VIDEO_LIVE_WEBHOOK_PORT`), and the account webhook is registered to it. A video is then uploaded, and the test asserts that Cloudflare's signed webhook alone moves the document to `ready` (no sync or API polling). The previous webhook is restored afterwards.
- **Mux and Bunny webhook delivery** (`test/live/webhook-delivery-mux.test.ts`, `webhook-delivery-bunny.test.ts`): the same, for webhooks registered by hand in the dashboards. Set `VIDEO_LIVE_WEBHOOK_PUBLIC_URL` and `VIDEO_LIVE_WEBHOOK_PORT`, register `<url>/api/videos/webhook/mux` and `…/bunny`, and set `MUX_WEBHOOK_SECRET` (Bunny uses `BUNNY_STREAM_WEBHOOK_SECRET`, the Read-Only API key). `npx payload-video-streaming webhooks --url <url>` prints the steps.
- 404 handling.
- `adoptExisting()` + `syncPending()` against the real list API: an untracked video is adopted and settled to `ready` without webhooks.
- The full plugin flow through Payload: upload, sync, public playback, toggling `signedPlayback` (pushed to Cloudflare), signed playback, and deleting the document, which removes the video from Cloudflare.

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
- Webhook delivery runs only when opted in (`VIDEO_LIVE_WEBHOOK_TUNNEL=true`), because an account has a single webhook URL and the test needs `cloudflared`. Quick-tunnel provisioning is rate-limited (HTTP 429), so the test retries with backoff.
- **AI caption quality** isn't asserted: the fixture audio is a sine tone, so the live test only checks that generation is accepted and finishes (`ready` or `error`).
- **Live streaming (live inputs)** is out of scope for v1.
- **Mux and Bunny Stream** are planned; their fakes, suites and CI axes don't exist yet.
- **Third-party players** other than hls.js (Video.js, Vidstack, Shaka, dash.js) are documented snippets in `examples/players/README.md`, not tested code. They only consume the same `source.hls` / `source.dash` URLs that the hls.js test exercises.
- The Payload 3 suite runs in a copied workspace (`scripts/test-payload3.sh`) with Payload 3.94.2 installed, rather than through aliasing.
