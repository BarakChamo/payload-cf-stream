# Plan: multi-provider video (Cloudflare Stream, Mux, Bunny Stream)

Status: implemented on `feat/multi-provider`, 2026-12-03 (Phases 1–4; Phase 0's live checks wait for Mux and Bunny accounts, and each provider guide lists what is still unverified). Every decision below is made, and the reasoning is given. The only items left to you are in [What you need to provide](#what-you-need-to-provide).

The provider facts come from the official docs of Cloudflare, Mux and Bunny, read on 2026-12-03. Items marked *unverified* get checked by a live spike before the code that depends on them is written ([Phase 0](#phase-0-spikes-15-days)).

## 1. Goal

Turn `payload-cf-stream` into one plugin that manages video on **Cloudflare Stream, Mux and Bunny Stream** through a single collection, admin UI, block, frontend API and test setup. Developers pick a provider in config; editors and frontend code don't change. Nothing in the Cloudflare feature set gets worse.

No existing plugin covers more than one provider for Payload 4:

- `@oversightstudio/mux-video`, `@pro-laico/payload-mux` and `@simmalugnt-se/payload-mux` are Mux-only and support Payload 3 only.
- `payload-video-stream` (npm, webowodev) is Cloudflare-only and works through Payload upload collections. Mux is on its "planned" list.

## 2. Name

**Decision: `payload-video-streaming`**, with the GitHub repo renamed to `BarakChamo/payload-video-streaming`. Both are free (checked 2026-12-03).

- It says what the plugin does, so it matches searches for "payload video streaming", "payload mux" and "payload bunny" alongside the npm keywords (`video-streaming`, `cloudflare-stream`, `mux`, `bunny-stream`, `hls`).
- It's one suffix away from **`payload-video-stream`** (npm, webowodev), a Cloudflare-only plugin with the same goal. npm allows the name, since it rejects only names that differ by punctuation. The README gets a short "How this differs from payload-video-stream" note so people can tell them apart: Payload 4 support, three providers, direct browser uploads, blocks and players.
- GitHub redirects the old repo URL automatically after a rename.

Exports get neutral names (see [§9](#9-public-api)).

## 3. Compatibility with `payload-cf-stream`

**Decision: a clean break with a migration script, not a compatibility layer.**

- `payload-cf-stream` has been public for 2 days at 0.1.x/beta. A compatibility layer would carry Cloudflare-only names forever for very few users.
- The last `payload-cf-stream` release (0.2.0) only adds a README notice and `npm deprecate` pointing to `payload-video-streaming`. Its code stays as it is.
- `payload-video-streaming` ships `migrateFromCfStream()` as a server helper and an `npx payload-video-streaming migrate-cf-stream` command. It copies or renames documents and fields as in [§6](#6-collection-schema), and is idempotent. The guide shows how to keep the old `cf-stream-videos` slug, so relationships keep working with no data copy.

## 4. Architecture

```text
payload-video-streaming                 core plugin: collection, endpoints, hooks, jobs, block, migration helper
payload-video-streaming/cloudflare      cloudflareStream() provider + standalone REST client, signing, webhook helpers
payload-video-streaming/mux             muxVideo() provider + standalone REST client, signing, webhook helpers
payload-video-streaming/bunny           bunnyStream() provider + standalone REST client, signing, webhook helpers
payload-video-streaming/client          admin components (uploader, panels, block label)
payload-video-streaming/react           frontend: Video, VideoBlock, videoJSXConverters, getVideoSource, useVideoSource
payload-video-streaming/testing         in-process fakes for all three providers + startFake*() helpers
```

- **One package with subpath exports, not a monorepo of `@scope/*` packages.**
  - Each provider is its own entry point, so an app loads only the providers it imports.
  - There's one version, one changelog and one release flow (the current GitHub workflow keeps working).
  - It's the setup with the least maintenance.
- **Several providers at once.** `providers: [cloudflareStream(...), muxVideo(...)]` with `defaultProvider`. Each document records its provider, so a site can switch providers for new uploads while old videos keep playing. Moving videos between providers is out of scope (see [§13](#13-out-of-scope)).

### Dependency policy: REST at runtime, SDKs only for types

The goal is the smallest possible install and runtime: nothing provider-specific is installed in a user's app.

- **At runtime, every provider is called through its REST API with `fetch`.** No provider SDK is a dependency or a peer dependency:
  - **Cloudflare:** already plain `fetch`.
  - **Mux:** its Node SDK is mid-rename (`@mux/mux-node` → `@mux/ts`) and about 5–6 MB unpacked.
  - **Bunny:** has no official JavaScript SDK for Stream.
  - **Signing** uses `node:crypto` and **webhook checks** use HMAC, both built into Node.
  - **Mux uploads** use a small Content-Range chunk uploader written in the plugin (~100 lines), not `@mux/upchunk`.
- **The only runtime dependency stays `tus-js-client`**, used by the browser uploader for Cloudflare and Bunny. Even this is optional to load: the uploader imports it lazily, only when a tus upload starts.
- **Provider packages are allowed as `devDependencies`, for types only:**
  - **Mux:** `@mux/ts`, whose resource and webhook types keep our REST client honest.
  - **Cloudflare:** `cloudflare`, the official TypeScript SDK, for its Stream types.
  - **Bunny:** no package exists. Types are generated at development time from its public OpenAPI spec (`video.bunnycdn.com/openapi/…`) with `openapi-typescript` (also a dev dependency) and committed. The same can be done for Mux's `api-spec.json` if `@mux/ts` types prove awkward.
- **Enforced in CI, so the policy can't erode:**
  - **No runtime imports:** a lint `no-restricted-imports` rule (ESLint then, oxlint now) forbids non-type imports of `@mux/ts` and `cloudflare` in `src/`. Only `import type` is allowed.
  - **No leaks into the package:** after `npm run build`, a check fails if any file in `dist/` (`.js` or `.d.ts`) references a dev-only package. The public types are always the plugin's own neutral types (`VideoSource`, `NeutralAsset`, …), never re-exported SDK types, so users never need those packages installed.
  - **Install size:** the `npm pack` step reports the unpacked size and fails if it grows past a budget.

## 5. The provider interface

The core never imports a provider. Providers implement this interface (abridged), and the core reads `capabilities` to decide what the admin shows and which endpoints exist.

```ts
interface VideoProvider {
  id: string                         // 'cloudflare' | 'mux' | 'bunny' | custom
  capabilities: ProviderCapabilities
  // Uploads
  createDirectUpload(input: UploadInput): Promise<DirectUpload>   // see below
  importFromUrl(input: ImportInput): Promise<ProviderRef>
  uploadFile(input: ServerUploadInput): Promise<ProviderRef>       // server-side (scripts, migrations)
  resolveUpload?(uploadId: string): Promise<ProviderRef | null>    // Mux: upload → asset is two steps
  // Assets
  getAsset(ref: ProviderRef): Promise<NeutralAsset | null>         // null = gone (404)
  listAssets(cursor?: string): Promise<{ assets: NeutralAsset[]; next?: string }>  // adoptExisting()
  updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset>
  deleteAsset(ref: ProviderRef): Promise<void>
  // Playback
  playback(asset: StoredAsset, opts: PlaybackOptions): Promise<PlaybackUrls>   // signs when needed
  // Optional features (presence ⇔ capability)
  captions?: { list; upload; generate?; remove }
  downloads?: { list; create; remove }
  webhook?: { verify(rawBody: string, headers: Headers): Promise<WebhookEvent[]> }
}

type DirectUpload =
  | { protocol: 'tus'; endpoint: string; headers?: Record<string, string>; metadata?: Record<string, string>; ref: ProviderRef }
  | { protocol: 'post'; url: string; ref: ProviderRef }                           // Cloudflare basic ≤200 MB
  | { protocol: 'put-chunked'; url: string; chunkMultiple: number; uploadId: string } // Mux
```

**Neutral status:** `waiting` (upload not received), `queued`, `processing` (with `progress` when the provider reports it), `ready` and `error`. Each provider maps its own states to these:

| Neutral | Cloudflare | Mux | Bunny (API `status`) | Bunny (webhook `Status`) |
|---|---|---|---|---|
| waiting | pendingupload | upload `waiting` | 0 Created | 6 PresignedUploadStarted |
| queued | queued, downloading | — | 1 Uploaded | 0 Queued |
| processing | inprogress (pct) | asset `preparing` (no %) | 2 Processing, 3 Transcoding, 7/8 JIT (`encodeProgress`) | 1 Processing, 2 Encoding |
| ready | ready | asset `ready` | 4 Finished | 3 Finished, 4 ResolutionFinished |
| error | error | asset `errored`, upload `errored`/`timed_out`/`cancelled` | 5 Error, 6 UploadFailed | 5 Failed, 8 PresignedUploadFailed |

Bunny uses **different numbers** for the same states in its API and in its webhooks, so it needs two mapping tables, as above.

## 6. Collection schema

Default slug `videos`, configurable. Fields are neutral, and fields a provider can't use are hidden for its documents.

| Field | Notes | From `payload-cf-stream` |
|---|---|---|
| `title` | | `title` |
| `provider` | select, read-only, indexed | (new) `'cloudflare'` |
| `assetId` | provider's asset ID (CF uid, Mux asset id, Bunny guid); unique together with `provider` | `streamUID` |
| `playbackId` | Mux only: the playback ID matching the current policy | (new) |
| `uploadId` | Mux only, until the asset exists | (new) |
| `status`, `progress`, `readyToStream` | neutral status ([§5](#5-the-provider-interface)) | `status`, `encodingProgress`, `readyToStream` |
| `duration`, `width`, `height`, `size` | | same |
| `signedPlayback` | per-video on CF and Mux; read-only on Bunny, where it mirrors the library setting | `requireSignedURLs` |
| `allowedOrigins` | CF only, per video | same |
| `thumbnailTime` | **seconds** (neutral). CF converts it to a fraction of the duration, Mux sends it as `?time=`, Bunny uses it at creation or by setting the thumbnail | `thumbnailTimestampPct` × duration |
| `captions[]`, `downloads` | neutral shapes | same |
| `error { code, message }` | | same |
| `meta` | CF `meta`, Bunny `metaTags`; Mux `passthrough` holds the Payload doc ID | same |
| `replacedAssetId` | replace-video flow | `replacedStreamUID` |
| `providerData` | raw last response (hidden JSON) | `cloudflare` |
| `playback` | virtual, as today | same |

Documents are linked to provider assets by ID (`passthrough` on Mux, `meta`/`metaTags` on CF and Bunny), not by event order. Mux recommends this explicitly.

## 7. How each provider maps

### Uploads

| | Cloudflare | Mux | Bunny |
|---|---|---|---|
| Browser upload | `post` ≤200 MB, else `tus` (via the existing proxy endpoint) | `put-chunked` to a one-time URL (`POST /video/v1/uploads`, `cors_origin` = request origin, `passthrough` = doc ID) | `tus` straight to `video.bunnycdn.com/tusupload`, after the server creates the video and signs the headers (`SHA256(libraryId + apiKey + expires + videoId)`) |
| Import by URL | `/stream/copy` | `POST /assets` with `inputs[].url` | `POST /videos/fetch` |
| Server upload | multipart / tus | single PUT to an upload URL | `PUT /videos/{id}` binary |
| Storage reserved while pending | yes (`maxDurationSeconds`) | no | no |

### Playback and signing

| | Cloudflare | Mux | Bunny |
|---|---|---|---|
| HLS | `customer-…/{id|token}/manifest/video.m3u8` | `stream.mux.com/{playbackId}.m3u8?token=` | `{cdnHost}/{guid}/playlist.m3u8` (directory token in the path when CDN tokens are on) |
| DASH | yes | **no** | **no** |
| iframe player | `…/iframe` | `player.mux.com/{playbackId}` | `player.mediadelivery.net/embed/{libraryId}/{guid}?token=&expires=` |
| Poster / animated | `thumbnail.jpg` / `thumbnail.gif` | `image.mux.com/{pid}/thumbnail.jpg`, `animated.gif\|webp` | `thumbnail.jpg`, `preview.webp\|gif` |
| MP4 download | per-video on demand | static renditions per asset (`highest.mp4`, `audio.m4a`) | library-wide `EnableMP4Fallback` (`play_720p.mp4`), new uploads only |
| Signing | RS256 JWT, local key or `/token` | RS256 JWT **per audience** (`v` video, `t` thumbnail, `g` gif, `s` storyboard); image transforms go inside the token | SHA256 **embed token** for the iframe, plus an HMAC-SHA256 **CDN directory token** (`HS256-…`) for HLS and images; library-wide |
| Turning signing on/off for one video | flag on the video | add a playback ID with the new policy, then delete the old one | not possible (library setting) |

The existing token-lifetime rule (`coverDuration`) applies to all three. The Mux provider signs up to four tokens per view, one per audience. Each provider's `playback()` returns URLs that are already signed, so the frontend never sees signing details.

### Webhooks (optional for every provider, as today)

| | Cloudflare | Mux | Bunny |
|---|---|---|---|
| Endpoint | `/api/videos/webhook/cloudflare` | `/api/videos/webhook/mux` | `/api/videos/webhook/bunny` |
| Verification | `Webhook-Signature: time=,sig1=` HMAC-SHA256 of `time.body` | `Mux-Signature: t=,v1=` HMAC-SHA256 of `t.body` | `X-BunnyStream-Signature` = HMAC-SHA256 of the raw body, keyed with the library's Read-Only key (no timestamp) |
| Replay / ordering | timestamp tolerance | timestamp tolerance; duplicates possible → idempotent | deduplicate by `EventId`; order by payload `Timestamp`; reject events older than the tolerance |

The `syncPending` job and `POST /sync-pending` work for every provider, so webhooks stay optional. For Mux, pending uploads are resolved first with `GET /uploads/{id}` to find their asset.

### Features by provider

| Feature | Cloudflare | Mux | Bunny | When a provider lacks it |
|---|---|---|---|---|
| Captions upload | VTT | VTT/SRT (by URL, so the plugin serves a short-lived signed URL to the file) | base64 VTT | — |
| AI captions | 12 languages | en, es, it, pt, de, fr, auto | 56 languages (transcribe) | panel lists only the provider's languages |
| Downloads | per video | per asset | library-wide (read-only status) | panel shows "managed in Bunny library settings" |
| Encoding progress % | yes | no | yes | spinner instead of a percentage |
| DASH | yes | no | no | `source.dash` is omitted (type becomes optional) |
| Per-video signed playback | yes | yes (playback ID swap) | no | field shown read-only with the library state |
| Per-video allowed origins | yes | no (environment playback restrictions) | no (library referrers) | field hidden |
| Adopt existing library | yes | yes (list assets) | yes (list videos) | — |

## 8. Admin UI

The UI stays as it is, with each panel gated by `capabilities`:

- **Uploader:** uses `tus-js-client` for `tus` (Cloudflare through the proxy, Bunny directly with signed headers), XHR for `post`, and the new chunked uploader for `put-chunked`. Pause, resume and cancel work for `tus` and `put-chunked`.
- **Player preview:** the provider's iframe, with a token when signed.
- **Captions panel:** shows the language list and actions the provider supports.
- **Downloads panel:** offers per-video actions where the provider supports them, and a read-only explanation for Bunny's library-wide setting.
- **Provider choice when uploading:** with several providers configured, the uploader shows a select (default `defaultProvider`). With one, nothing changes.

## 9. Public API

```ts
import { videoPlugin, videoField, videoBlock, videoBlockReferences, getVideo } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'
import { muxVideo } from 'payload-video-streaming/mux'
import { bunnyStream } from 'payload-video-streaming/bunny'

videoPlugin({
  providers: [muxVideo({ tokenId, tokenSecret, signingKey, webhookSecret })],
  // defaultProvider: 'mux',
  collection: { slug: 'videos', access: { read: () => true } },
  playback: { expiresIn: 3600, coverDuration: true },
  videoBlock: true,
  syncPendingTask: { cron: '*/5 * * * *' },
})
```

- Renames:
  - `cfStreamPlugin` → `videoPlugin`
  - `cfStreamVideoField` → `videoField`
  - `cfStreamVideoBlock` → `videoBlock`, with default slug `video`
  - `cfStreamBlockReferences` → `videoBlockReferences`
  - `getCFStream` → `getVideo`
- Frontend (`payload-video-streaming/react`):
  - `StreamVideo` → `Video`
  - `VideoBlock` keeps its name
  - `cfStreamJSXConverters` → `videoJSXConverters`
  - `getStreamSource` / `useStreamSource` → `getVideoSource` / `useVideoSource`
  - `StreamSource` → `VideoSource`, which gains `provider` and makes `dash` optional
- **Player options per provider.** The iframe player options are mapped per provider in a pure table:
  - Bunny's player autoplays by default, so the plugin always sends `autoplay` explicitly.
  - Each provider uses its own name for the start-time option.
- **Environment variables:**
  - Cloudflare: the current `CLOUDFLARE_*` variables are kept.
  - Mux uses its own documented names: `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_SIGNING_KEY_ID`, `MUX_SIGNING_KEY_PRIVATE`, `MUX_WEBHOOK_SECRET`.
  - Bunny: `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOSTNAME`, `BUNNY_STREAM_TOKEN_KEY`, `BUNNY_CDN_TOKEN_KEY`, `BUNNY_STREAM_WEBHOOK_SECRET` (the Read-Only key).
  - `videoOptionsFromEnv()` sets up every provider whose variables are present.

## 10. Testing

The same standard as today, for every provider:

- **Fakes:** add `FakeMux` and `FakeBunny` next to the Cloudflare fake, in `payload-video-streaming/testing`, in-process with no network. Each covers:
  - its upload protocol
  - its status lifecycle and signed webhooks (with the real header formats)
  - token checks on delivery URLs
  - the shared HLS fixture
- **Unit tests** for each provider's client, signing (Mux tokens per audience, Bunny embed and CDN tokens checked against the official reference implementations), webhook verification, status mapping, and the chunked uploader.
- **Integration tests:** the existing suites run against **each provider**, through a `TEST_PROVIDER=cloudflare|mux|bunny` matrix next to `TEST_DB`. CI runs 3 providers × 3 databases × Payload 3 and 4.
  - Provider-specific suites cover the Mux upload-to-asset resolution and playback ID swap, and Bunny's library-wide security.
- **E2E:** admin upload, playback, captions and downloads, plus the frontend example pages, for each provider against its fake.
- **Live suites:** opt-in for each provider when its credentials are in `.env`. They tag every resource they create and clean up afterwards, as the Cloudflare suite does. Each also has a `cleanup:live:<provider>` command.
- **CI cost:** the matrix grows from 9 to 21 jobs. Integration jobs run in parallel, and E2E runs once per provider on Payload 4 and once on Payload 3 for Cloudflare only (version-specific code is provider-independent).

## 11. Phases

Each phase ends with a beta release through the existing release flow. Phases 1–3 ship as `0.x` betas of `payload-video-streaming`, and Phase 4 ships `1.0`.

### Phase 0: spikes (1.5 days)

With real accounts, confirm the *unverified* items before building on them:

- **Bunny:**
  - Is the webhook secret the Read-Only key, or a separate value after `resetWebhookSigningSecret`?
  - Does a second `PUT` replace a video's file?
  - The CDN hostname format.
  - Rate limits.
  - Which `thumbnailTime` updates are allowed after creation.
- **Mux:**
  - Maximum upload size.
  - The iframe player's query parameters (`player.mux.com`).
  - Whether captions by URL accept our signed short-lived URLs.
  - The signing key's encoding.

Results go into `docs/providers/*.md`.

### Phase 1: rename and extract the core (3–4 days, Cloudflare only)

- Rename the repo and package, and switch to neutral names and schema ([§6](#6-collection-schema), [§9](#9-public-api)).
- Define the provider interface and move the Cloudflare code into `payload-video-streaming/cloudflare` with no behavior change.
- Put the dependency policy in place: the type-only dev dependencies, the lint rule, and the `dist/` and install-size checks in CI.
- The webhook endpoint becomes per provider, the admin is gated by capabilities, and `VideoSource` gains `provider`.
- Write `migrateFromCfStream()` and the migration guide, and deprecate `payload-cf-stream` on npm.
- The whole existing test suite passes unchanged in behavior; it's the regression net.
- Release `payload-video-streaming@0.1.0-beta.0`.

### Phase 2: Mux (4–5 days)

- Provider, REST client (typed with `@mux/ts` types at dev time), signing per audience, webhook verification, the chunked uploader, and the playback ID swap for turning signing on and off.
- Fake, unit, integration (×3 databases ×2 versions), E2E and live suites.
- Docs, an example config, and the player snippets: Mux Player and Video.js with `@videojs/mux-video`.
- Release `0.2.0-beta.0`.

**Why Mux before Bunny:**

- Its model is closest to Cloudflare's: per-video signing, RS256 JWTs and timestamped webhooks.
- It has the most existing demand: three Payload 3-only Mux plugins and no Payload 4 support.

### Phase 3: Bunny (4–5 days)

- Provider, REST client (typed from the OpenAPI spec), embed and CDN token signing, webhook verification with `EventId` deduplication, and the two status tables.
- tus with signed headers, library-wide settings shown read-only, and setup docs (library, token keys, webhook URL).
- Fake and the full test set as for Mux.
- Release `0.3.0-beta.0`.

### Phase 4: multi-provider polish and 1.0 (2–3 days)

- Several providers at once: the upload select, and `defaultProvider`.
- `videoOptionsFromEnv()` for all providers.
- Docs: a README per provider, and a feature matrix ([§7](#7-how-each-provider-maps)).
- Rewrite issues #1–#4 (thumbnails, bulk upload, watermarks, audio tracks) to be provider-neutral, with per-provider notes. All three providers support watermarks and audio tracks in different ways.
- Update ROADMAP. Stream Live becomes "Live video", across all three providers.
- Release `1.0.0`.

**Total: about 15–19 working days.**

## 12. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Unverified provider details (listed in Phase 0) | Spike them before the code that depends on them; record the answers in `docs/providers` |
| Bunny's library-wide security surprises editors who expect a per-video "private" switch | The field is read-only with an explanation; README section on Bunny security |
| Mux signed thumbnails need their parameters inside the token | `playback()` builds image URLs, and `VideoSource` exposes ready-made poster and animated URLs; custom sizes go through a `thumbnailUrl(source, opts)` helper that signs on the server |
| CI time triples | Parallel jobs; E2E limited as described in [§10](#10-testing); live suites never run in CI |
| Name confusion with `payload-video-stream` | A "how this differs" note in the README, and distinct keywords and description on npm |
| SDK types drift from the REST behavior we rely on | Types are only a development aid; the fakes and live suites test actual behavior. Dev dependencies are updated by Dependabot |
| A provider adds a feature only through its SDK | Every feature planned here has a documented REST endpoint; if one ever doesn't, it stays out rather than adding a runtime SDK |
| Provider API drift | Fakes are built from the docs; live suites catch drift before releases |

## 13. Out of scope

- Moving existing videos between providers. You can run two providers side by side instead.
- Live streaming, which stays on the roadmap and will be planned for all three providers together.
- DRM (Mux DRM, Bunny MediaCage Enterprise, Cloudflare doesn't offer it), beyond passing provider options through.
- Provider analytics dashboards (Mux Data, Bunny statistics, Cloudflare GraphQL), which stay on the roadmap.
- AWS, Azure and other providers. The provider interface is public, so others can add them.

## What you need to provide

1. **Accounts for live testing, before Phase 0.** Test accounts, not production ones, as with Cloudflare:
   - **Mux:** an environment with an access token (Video read/write, plus System write to create signing keys).
   - **Bunny:** a Stream library ID and its API key, and the account API key (to read library settings and the Read-Only key).
2. **Approve the GitHub repo rename** to `payload-video-streaming`, at the start of Phase 1, and the npm deprecation of `payload-cf-stream`.
