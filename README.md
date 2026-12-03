# payload-video-streaming

[![npm](https://img.shields.io/npm/v/payload-video-streaming.svg)](https://www.npmjs.com/package/payload-video-streaming) [![CI](https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml/badge.svg)](https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Video uploads, playback URLs and access control for **Payload CMS 3 and 4 (beta)**, backed by a video streaming provider.

| Provider | Entry point | Status |
| --- | --- | --- |
| [Cloudflare Stream](https://developers.cloudflare.com/stream/) | `payload-video-streaming/cloudflare` | Available |
| [Mux](https://www.mux.com/) | `payload-video-streaming/mux` | Available ([guide](./docs/providers/mux.md)) |
| [Bunny Stream](https://bunny.net/stream/) | `payload-video-streaming/bunny` | Available ([guide](./docs/providers/bunny.md)) |

What each provider supports. The admin shows only what the document's provider can do, and endpoints for unsupported features answer `501`:

| | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- |
| Browser upload | POST (≤200 MB) or tus | resumable chunked PUT | tus, signed by your server |
| Import by URL, server upload, adopt existing | ✓ | ✓ | ✓ |
| Encoding progress | ✓ | ✓ (while transcoding) | ✓ |
| Signed playback | per video | per video (playback ID swap) | library-wide (embed and CDN tokens) |
| Per-video allowed origins | ✓ | — (environment playback restrictions) | — (library referrers) |
| Poster time | ✓ | ✓ | at creation only |
| Captions | upload, AI (12 languages) | upload, AI (22 languages + auto) | upload, AI transcription |
| Downloads | MP4 and audio, per video | MP4 and audio, per video | MP4 fallback, library-wide |
| HLS / DASH | ✓ / ✓ | ✓ / — | ✓ / — |
| Webhooks | ✓ | ✓ | ✓ (signed with the library's Read-Only key) |

A streaming provider is not file storage. It ingests a video, encodes it, and serves it as adaptive HLS (and, on Cloudflare, DASH) with a player, thumbnails, captions and downloads, optionally behind signed tokens. This plugin connects Payload to that workflow, with the same collection, admin UI, block and frontend API for every provider:

- **A `videos` collection.** Each document is backed by a provider asset. Status, duration and dimensions are kept in sync. Each document records its provider, so several providers can be configured at once.
- **Direct-from-browser uploads.** Bytes never pass through your server. The provider picks the protocol: a single POST, a resumable **tus** upload or chunked PUTs, with pause and resume where the protocol allows. `tus-js-client` is only loaded when a tus upload starts.
- **Admin UI:**
  - drag and drop upload with progress
  - live processing status
  - an embedded player
  - "Replace video"
  - an import-from-URL button
  - list thumbnails
  - caption management (upload `.vtt` or generate with AI)
  - MP4 and audio download toggles

  Panels appear only when the document's provider supports them.
- **Video blocks and any player.** A video block for layout builders and Lexical rich text, plus `payload-video-streaming/react` to render videos with the provider's player or any HLS player you like. See [Using videos in your content](#using-videos-in-your-content).
- **Playback URLs everywhere.** A virtual `playback` field adds HLS, iframe, thumbnail (and, on Cloudflare, DASH and watch) URLs to every REST, GraphQL and Local API read, including through relationships.
- **Signed playback and private videos.** Turn on `signedPlayback` per video. Tokens are signed locally when the provider has a signing key, and outlast the video so they never expire mid-playback. A `playback` access hook decides who receives them.
- **Webhooks are optional.** Signed notifications update documents the moment encoding finishes. Without them, the admin UI polls while a video is open, and a built-in **sync-pending** job (or `POST /sync-pending` from any cron) settles everything else. See [Keeping status in sync](#keeping-status-in-sync).
- **Adopt an existing library.** `adoptExisting()` creates documents for assets already in your provider account.
- **Import by URL and a server API**, for example `getVideo(payload).uploadFile(buffer)`.
- **Two-way sync.** Editing `signedPlayback`, `allowedOrigins`, the poster time, the title or `meta` in Payload pushes the change to the provider. Deleting a document deletes the asset.
- **Database-agnostic.** Works with the SQLite, Postgres and MongoDB adapters and only uses portable field types. Every nested write passes `req`, so it joins your transaction.
- **Easy local development.** A built-in **fake provider server** lets you develop and test without an account, containers or network access.
- **Small install.** Providers are called through their REST APIs with `fetch`. No provider SDK is installed in your app; the only runtime dependency is `tus-js-client`.

> **Examples:** see [`examples/`](./examples) for video blocks, frontend pages, bring-your-own players, private members-only videos, webhook-free sync, custom upload UIs, server scripts and testing with the fake server.

> **Coming from `payload-cf-stream`?** This package is its successor. See [Migrating from payload-cf-stream](./docs/migrating-from-payload-cf-stream.md).

> The plugin has been tested against Payload `4.0.0-beta.12` and `3.94.2`, on SQLite, Postgres and MongoDB. See [TESTING.md](./TESTING.md).

### How this differs from `payload-video-stream`

[`payload-video-stream`](https://www.npmjs.com/package/payload-video-stream) is a separate, Cloudflare-only plugin that works through Payload upload collections. This plugin supports Payload 4 as well as 3, is built for several providers, uploads directly from the browser to the provider, and ships a video block, frontend components and bring-your-own-player support.

## Requirements

| | |
| --- | --- |
| Payload | `^3.94.0` or `^4.0.0-beta.12` (the same package works for both) |
| Node | Whatever your Payload version requires (v4: `^24.22.3 \|\| >=26.13.1`) |
| A provider account | **Cloudflare Stream**: Stream enabled and an API token. **Mux**: an environment and an access token (Mux Video read + write). **Bunny Stream**: a video library and its API key |

## Install

```bash
npm install payload-video-streaming   # or pnpm add / bun add / yarn add
```

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'

export default buildConfig({
  // ...
  plugins: [
    videoPlugin({
      providers: [
        cloudflareStream({
          accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
          apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
          webhook: { secret: process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET },
        }),
      ],
    }),
  ],
})
```

Then regenerate the admin import map so Payload can find the plugin's admin components:

```bash
npx payload generate:importmap
```

Or configure everything from environment variables. `videoOptionsFromEnv()` sets up every provider whose variables are present:

```ts
import { videoOptionsFromEnv, videoPlugin } from 'payload-video-streaming'

plugins: [videoPlugin(videoOptionsFromEnv({ cloudflare: { upload: { maxDurationSeconds: 1800 } } }))]
```

## Cloudflare setup

1. **Account ID.** Log in to the dashboard and pick the account. The 32-character hex string in the URL (`dash.cloudflare.com/<ACCOUNT_ID>/…`) is the account ID.
2. **Enable Stream** and buy storage minutes: **Media → Stream**. Uploads fail with error `10011 Storage capacity exceeded` until the account has storage minutes.
3. **API token.** Go to **My Profile → API Tokens → Create Custom Token** and set:
   - Permissions: **Account · Stream · Edit**
   - Account Resources: **Include → your account**
4. *Optional:* **Customer code.** This is the `XXXX` in `customer-XXXX.cloudflarestream.com`. The provider discovers it from API responses automatically, so you only need to set it to avoid an extra API call.
5. *Optional:* **Signing key** for signed URLs at scale. Run this once:
   ```bash
   curl -X POST -H "Authorization: Bearer $TOKEN" \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/keys
   ```
   Store `result.id` and `result.pem` as `CLOUDFLARE_STREAM_SIGNING_KEY_ID` and `CLOUDFLARE_STREAM_SIGNING_KEY_PEM`. The base64 PEM can be used as returned. Cloudflare only shows the PEM once.
6. *Optional:* **Webhook.** Each account has **one** webhook URL. Register yours and keep the secret it returns:
   ```bash
   curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"notificationUrl":"https://your-site.com/api/videos/webhook/cloudflare"}' \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/webhook
   ```
   Set `result.secret` as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`. Cloudflare can't call localhost. That's fine, because the admin UI polls for status during development.

## Mux setup

1. In the Mux dashboard, create an **access token** for your environment with **Mux Video: Read and Write** (add **System: Write** if you want the plugin's setup script to create a signing key).
2. *Optional, for signed playback:* create a **signing key** (Settings → Signing keys, or `examples/server-scripts/setup-mux.ts`) and keep its id and base64 private key. Without one, signed videos have no playback URLs, because Mux has no API that mints tokens.
3. *Optional:* add a **webhook** pointing at `https://your-site.com/api/videos/webhook/mux` and keep its signing secret.

```ts
import { muxVideo } from 'payload-video-streaming/mux'

videoPlugin({ providers: [muxVideo({ tokenId: process.env.MUX_TOKEN_ID!, tokenSecret: process.env.MUX_TOKEN_SECRET! })] })
```

Details, limits and how signed playback works: [docs/providers/mux.md](./docs/providers/mux.md).

## Bunny Stream setup

1. Create a **video library** (Stream → Add video library). From its **API** page, note the **library ID**, the **API key** and the **CDN hostname** (`vz-….b-cdn.net`).
2. *Optional, for private videos:* turn on **embed view token authentication** (Security) and/or **CDN token authentication** on the library's pull zone, and pass the keys as `embedTokenKey` / `cdnTokenKey`. On Bunny this applies to the whole library, not per video.
3. *Optional:* set the library's **webhook URL** to `https://your-site.com/api/videos/webhook/bunny` and pass the library's **Read-Only API key** as `webhook.secret` (Bunny signs webhooks with it).

Two library settings affect what you'll see:

- **Encoding can wait in a slow queue.** On Bunny's standard encoding tier, new videos can sit at "processing, 0%" for a long time before encoding starts. In our tests on a new library (2026-12-03), uploads and URL imports stayed there for over 15 minutes. After switching the library to **Premium encoding** (paid), the same files were ready in under a minute. The plugin just reports what Bunny says, so a video stuck at 0% is waiting for Bunny, not failing. Check the library's encoding tier before you go live.
- **"Block direct URL file access"** (library security) makes the CDN answer `403` to requests without a `Referer` header. Players on your web pages are unaffected because browsers send one. Server-side fetches, native apps, and pages with `referrer-policy: no-referrer` get `403` for the HLS URL, poster and MP4 files. For those, turn the setting off or use token authentication instead.

```ts
import { bunnyStream } from 'payload-video-streaming/bunny'

videoPlugin({
  providers: [
    bunnyStream({
      libraryId: process.env.BUNNY_STREAM_LIBRARY_ID!,
      apiKey: process.env.BUNNY_STREAM_API_KEY!,
      cdnHostname: process.env.BUNNY_STREAM_CDN_HOSTNAME!,
    }),
  ],
})
```

Details, limits and library-wide settings: [docs/providers/bunny.md](./docs/providers/bunny.md).

## Environment variables

`videoOptionsFromEnv(overrides?, env?)` reads these and sets up every provider whose required variables are present. Anything passed in `overrides` wins; `overrides.cloudflare`, `overrides.mux` and `overrides.bunny` are merged into each provider's options, and `overrides.providers` replaces the detected providers.

**Core:**

| Variable | Option |
| --- | --- |
| `VIDEO_DEFAULT_PROVIDER` | `defaultProvider` |
| `VIDEO_SIGNED_PLAYBACK` (or `CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS`) | `upload.signedPlayback` |
| `VIDEO_TOKEN_TTL_SECONDS` (or `CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS`) | `playback.expiresIn` |
| `VIDEO_SYNC_CRON` (or `CLOUDFLARE_STREAM_SYNC_CRON`) | `syncPendingTask.cron` (e.g. `*/5 * * * *`) |

**Cloudflare Stream** (configured when `CLOUDFLARE_ACCOUNT_ID` is set; `cloudflareOptionsFromEnv()` from `payload-video-streaming/cloudflare` reads the same variables):

| Variable | `cloudflareStream()` option |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `accountId` (required) |
| `CLOUDFLARE_STREAM_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) | `apiToken` (required) |
| `CLOUDFLARE_STREAM_CUSTOMER_CODE` | `customerCode` |
| `CLOUDFLARE_STREAM_DELIVERY_BASE_URL` | `deliveryBaseUrl` |
| `CLOUDFLARE_STREAM_API_BASE_URL` | `apiBaseUrl` |
| `CLOUDFLARE_STREAM_WEBHOOK_SECRET` | `webhook.secret` |
| `CLOUDFLARE_STREAM_SIGNING_KEY_ID` + `CLOUDFLARE_STREAM_SIGNING_KEY_PEM` (or `_JWK`) | `signingKey` |
| `CLOUDFLARE_STREAM_MAX_DURATION_SECONDS` | `upload.maxDurationSeconds` |
| `CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES` | `upload.directUploadMaxBytes` |
| `CLOUDFLARE_STREAM_ALLOWED_ORIGINS` (comma-separated) | `upload.allowedOrigins` |
| `CLOUDFLARE_STREAM_WATERMARK_UID` | `upload.watermarkUID` |

**Mux** (configured when `MUX_TOKEN_ID` and `MUX_TOKEN_SECRET` are set; Mux's own variable names; `muxOptionsFromEnv()` from `payload-video-streaming/mux`):

| Variable | `muxVideo()` option |
| --- | --- |
| `MUX_TOKEN_ID` | `tokenId` (required) |
| `MUX_TOKEN_SECRET` | `tokenSecret` (required) |
| `MUX_SIGNING_KEY_ID` + `MUX_SIGNING_KEY_PRIVATE` | `signingKey` |
| `MUX_WEBHOOK_SECRET` | `webhook.secret` |
| `MUX_API_BASE_URL` | `apiBaseUrl` |
| `MUX_UPLOAD_CORS_ORIGIN` | `upload.corsOrigin` |
| `MUX_VIDEO_QUALITY` (`basic`, `plus`, `premium`) | `upload.videoQuality` |
| `MUX_UPLOAD_TIMEOUT_SECONDS` | `upload.timeoutSeconds` |
| `MUX_TEST_ASSETS` (`1`/`true`) | `upload.test` |
| `MUX_PLAYBACK_RESTRICTION_ID` | `playback.playbackRestrictionId` |

**Bunny Stream** (configured when `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY` and `BUNNY_STREAM_CDN_HOSTNAME` are set; `bunnyOptionsFromEnv()` from `payload-video-streaming/bunny`):

| Variable | `bunnyStream()` option |
| --- | --- |
| `BUNNY_STREAM_LIBRARY_ID` | `libraryId` (required) |
| `BUNNY_STREAM_API_KEY` | `apiKey` (required) |
| `BUNNY_STREAM_CDN_HOSTNAME` | `cdnHostname` (required) |
| `BUNNY_STREAM_TOKEN_KEY` | `embedTokenKey` |
| `BUNNY_CDN_TOKEN_KEY` | `cdnTokenKey` |
| `BUNNY_STREAM_WEBHOOK_SECRET` (the library's Read-Only API key) | `webhook.secret` |
| `BUNNY_STREAM_COLLECTION_ID` | `collectionId` |
| `BUNNY_STREAM_API_BASE_URL` | `apiBaseUrl` |

## Options

### `videoPlugin()`

| Option | Default | Description |
| --- | --- | --- |
| `providers` | (required unless `disabled`) | The providers, e.g. `[cloudflareStream({ … })]`. Each needs a unique `id` |
| `defaultProvider` | the first provider | Provider for new uploads when several are configured |
| `collection.slug` | `videos` | Collection slug |
| `collection.adminGroup` | (none) | Admin sidebar group |
| `collection.access` | Payload defaults (logged-in users) | Access functions for the videos collection, e.g. `{ read: () => true }` for public sites. See [Who can see videos](#who-can-see-videos) |
| `collection.override` | (none) | `(collection) => collection`: last chance to change the generated collection (access, fields, hooks…) |
| `access.upload` | collection `create` (or `update` when replacing) | Extra check for creating uploads and imports |
| `access.playback` | collection `read` | Extra check before handing out signed playback tokens |
| `access.manage` | collection `update` | Extra check for captions, downloads and sync |
| `upload.signedPlayback` | `false` | Default for new videos |
| `upload.thumbnailTime` | (none) | Default poster frame, in seconds |
| `upload.creator` | uploading user's ID | `(req) => string` stored as the asset's `creator` |
| `playback.expiresIn` | `3600` | Signed token lifetime in seconds (at most the providers' maximum; Cloudflare's is 86400) |
| `playback.coverDuration` | `{ factor: 2, marginSeconds: 600 }` | Extends tokens to `duration × factor + marginSeconds` so they outlast the video (still capped). `false` always uses `expiresIn` |
| `playback.populateOnRead` | `true` | Adds the virtual `playback` field on reads |
| `videoBlock` | `false` | `true` (or `{ slug, defaults, fields, … }`) registers the video block in `config.blocks`, so fields and Lexical can reference it by slug |
| `syncPendingTask` | `false` | `true` registers the `videoSyncPending` Payload jobs task (queue or run it yourself) |
| `syncPendingTask.cron` | (none) | How often to sync pending videos, e.g. `'*/5 * * * *'` (5 fields, or 6 with seconds). Adds the schedule and a `jobs.autoRun` entry, so nothing else is needed |
| `syncPendingTask.queue` | `videos` | Jobs queue for the schedule and autoRun entry |
| `syncPendingTask.autoRun` | `true` with `cron` | Set `false` if you run jobs yourself (a worker or `/api/payload-jobs/run`) |
| `syncPendingTask.schedule` | (none) | Full Payload jobs `schedule` array; overrides `cron`/`queue` |
| `syncPendingTask.batchSize` / `.slug` | `50` / `videoSyncPending` | Documents per run / task slug |
| `deleteFromProvider` | `true` | Delete the provider asset when its document is deleted |
| `disabled` | `false` | Keeps the schema but turns off endpoints, hooks and UI. `providers` may be empty |

### `cloudflareStream()`

| Option | Default | Description |
| --- | --- | --- |
| `accountId` | (required) | Cloudflare account ID |
| `apiToken` | (required) | API token with Stream:Edit |
| `id` / `label` | `cloudflare` / `Cloudflare Stream` | Provider id stored on documents, and its admin label. Set `id` to configure two accounts |
| `customerCode` | auto | `customer-<code>.cloudflarestream.com` |
| `deliveryBaseUrl` | (none) | Base URL for playback URLs, e.g. a custom or regional hostname. Overrides `customerCode` |
| `apiBaseUrl` | `https://api.cloudflare.com/client/v4` | Override for API gateways or proxies (or the fake server) |
| `signingKey` | (none) | `{ keyId, pem \| jwk }` for local token signing. Without it, tokens come from Cloudflare's rate-limited `/token` API |
| `webhook.secret` | (none) | Turns on `POST /api/videos/webhook/cloudflare` |
| `webhook.toleranceSeconds` | `300` | Maximum signature age |
| `upload.maxDurationSeconds` | `3600` | Cloudflare rejects longer videos (max 36000). Storage is reserved for this duration until the upload completes |
| `upload.directUploadMaxBytes` | 200 MB | Files above this use resumable tus uploads |
| `upload.tusChunkSize` | 50 MiB | Normalised to Cloudflare's rules (5–200 MiB, multiple of 256 KiB) |
| `upload.allowedOrigins` | `[]` | Hostnames allowed to embed new videos |
| `upload.expiryMinutes` | `360` | How long an upload URL stays valid |
| `upload.watermarkUID` | (none) | Watermark profile applied to new uploads |
| `upload.scheduledDeletionDays` | (none) | Auto-delete new videos after N days |
| `playback.accessRules` | (none) | Default [access rules](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/) embedded in tokens (at most 5) |
| `playback.iframe` / `playback.thumbnail` | (none) | Default iframe player and thumbnail options |
| `fetch` | global `fetch` | Custom fetch (tests) |

Cloudflare stores the poster position as a fraction of the duration. The plugin's `thumbnailTime` is in seconds, so a poster time chosen before the duration is known is applied as soon as the video is ready.

### `muxVideo()`

| Option | Default | Description |
| --- | --- | --- |
| `tokenId` / `tokenSecret` | (required) | Access token with Mux Video read + write |
| `id` / `label` | `mux` / `Mux` | Provider id stored on documents, and its admin label. Set `id` to configure two environments |
| `signingKey` | (none) | `{ keyId, privateKey }` (base64 PEM as Mux returns it) for signed playback. Tokens are signed per audience (video, poster, animated, storyboard) |
| `webhook.secret` / `.toleranceSeconds` | (none) / `300` | Turns on `POST /api/videos/webhook/mux` |
| `upload.chunkSize` | 16 MiB | Browser upload chunk size (rounded to a multiple of 256 KiB) |
| `upload.corsOrigin` | the uploading browser's origin | `cors_origin` of direct uploads |
| `upload.videoQuality` / `upload.maxResolutionTier` | Mux's defaults | `basic` / `plus` / `premium`; `1080p` / `1440p` / `2160p` |
| `upload.timeoutSeconds` | `3600` | How long an unused upload URL stays valid |
| `upload.test` | `false` | Create free, watermarked test assets that Mux deletes after 24 h |
| `playback.thumbnail` / `.animated` | (none) | Poster and animated preview options (inside the token for signed videos) |
| `playback.playbackRestrictionId` | (none) | Referrer / user-agent restriction added to every signed token |
| `delivery` | Mux's hosts | `{ stream, image, player }` base URLs, e.g. for a custom domain |
| `apiBaseUrl`, `fetch` | Mux's API, global `fetch` | Overrides for proxies and tests |

### `bunnyStream()`

| Option | Default | Description |
| --- | --- | --- |
| `libraryId` / `apiKey` / `cdnHostname` | (required) | The video library, its API key and its CDN hostname (or a full base URL for a custom hostname) |
| `id` / `label` | `bunny` / `Bunny Stream` | Provider id stored on documents, and its admin label. Set `id` to configure two libraries |
| `embedTokenKey` | (none) | Set when the library uses embed view token authentication: iframe URLs are signed |
| `cdnTokenKey` | (none) | Set when the pull zone uses CDN token authentication: HLS, images and MP4 URLs are signed (directory tokens, so segments inherit them) |
| `webhook.secret` / `.toleranceSeconds` | (none) / `21600` | The library's Read-Only API key; turns on `POST /api/videos/webhook/bunny`. Events older than the tolerance are ignored |
| `collectionId` | (none) | Put new videos in this Bunny collection |
| `upload.tusChunkSize` / `.tusSignatureTtlSeconds` | none / `86400` | tus chunk size; how long the browser's upload signature stays valid (min 3600) |
| `playback.iframe` | (none) | Default iframe options. `autoplay` is always sent, because Bunny's player autoplays otherwise |
| `playback.tokenCountries` | (none) | Lock signed CDN URLs to these countries |
| `apiBaseUrl`, `embedBaseUrl`, `fetch` | Bunny's hosts, global `fetch` | Overrides for proxies and tests |

On Bunny, signed playback and MP4 downloads are library settings, so the admin shows them read-only, and the poster time can only be set when the video is created.

### Several providers

```ts
videoPlugin({
  providers: [cloudflareStream({ … }), muxVideo({ … }), bunnyStream({ … })],
  defaultProvider: 'mux',
})
```

New uploads go to `defaultProvider`; with more than one provider the admin uploader shows a select. Existing documents keep playing from the provider that stores them, and a replacement upload stays on the same provider. Moving videos between providers isn't supported.

### Keeping status in sync

Providers encode videos asynchronously, so each document needs to hear when its video becomes `ready` (or fails). Pick whatever fits your deployment; **none of these are required for uploads or playback to work**:

| Mechanism | When it runs | Setup |
| --- | --- | --- |
| Admin polling | While an editor has the video open | None |
| Webhook | The moment the provider finishes | Register `/api/videos/webhook/<provider id>` with the provider and give the provider its secret ([Cloudflare setup](#cloudflare-setup)) |
| Sync-pending job | On your cron | `syncPendingTask: { cron: '*/5 * * * *' }` (or `VIDEO_SYNC_CRON`) |
| `POST /api/videos/sync-pending` | Whenever you call it | Any external cron, authenticated as a user with `update` access (e.g. an API key). `?limit=` up to 500 |
| `getVideo(payload).syncPending()` | From your own code | None |

Sync-pending only fetches documents that aren't `ready` or `error` yet, oldest update first, for every provider. If an asset has disappeared at its provider (for example, an upload URL that expired unused), its document is marked `error` with code `notFound`.

```ts
// Webhook-free: settle processing videos every minute
videoPlugin({ providers, syncPendingTask: { cron: '* * * * *' } })

// You already run Payload jobs elsewhere (worker, /api/payload-jobs/run): only schedule it
videoPlugin({ providers, syncPendingTask: { autoRun: false, cron: '*/5 * * * *', queue: 'default' } })
```

`cron` adds the task's schedule and a `jobs.autoRun` entry for its queue, alongside any `autoRun` you already have. That suits long-running servers. Payload starts its crons with the first admin or API request; standalone scripts need `getPayload({ config, cron: true })`. On serverless hosts, call the endpoint from a scheduled function instead.

### Statuses

Every provider's states map to five neutral statuses:

| Status | Meaning | Cloudflare | Mux | Bunny (API status) |
| --- | --- | --- | --- | --- |
| `waiting` | Waiting for the upload | `pendingupload` | upload `waiting` | 0 Created |
| `queued` | Received or being fetched, waiting to be processed | `queued`, `downloading` | asset `preparing` before transcoding | 1 Uploaded |
| `processing` | Encoding; `progress` holds a percentage when the provider reports one | `inprogress`, `live-inprogress` | asset `preparing` (transcoding) | 2 Processing, 3 Transcoding, 7/8 JIT |
| `ready` | Playable | `ready` | asset `ready` | 4 Finished |
| `error` | Processing failed (see the document's `error`) | `error` | asset `errored`; upload `errored`, `timed_out` or `cancelled` | 5 Error, 6 Upload failed |

Bunny's webhooks use different numbers for the same states; the plugin treats every Bunny webhook as "fetch the current state", so retries and out-of-order deliveries can't move a document backwards.

### Regions and data localization (Cloudflare)

Cloudflare Stream has **no per-video region or jurisdiction setting** in its API. Videos are stored and delivered from Cloudflare's global network. The provider exposes every endpoint it talks to, so it works with any regional or proxied setup:

- `apiBaseUrl`: route API calls through a gateway or proxy.
- `deliveryBaseUrl`: serve playback from a custom or regional hostname.

Account-level data localization (Cloudflare's [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/get-started/), EU/US) is configured in the Cloudflare dashboard, not through Stream. Cloudflare's [GraphQL datasets reference](https://developers.cloudflare.com/data-localization/metadata-boundary/graphql-datasets/) lists the Stream analytics datasets as **US only**. Check Cloudflare's current documentation for your compliance needs.

## Using videos in your content

### Who can see videos

The videos collection uses Payload's default access unless you set your own. By default, only logged-in users can read, create, update or delete videos. For a public site, let visitors read them:

```ts
videoPlugin({
  // ...
  collection: { access: { read: () => true } }, // any Payload access functions; unset operations keep the defaults
})
```

Readable doesn't mean watchable for private videos. Videos with `signedPlayback` only play with a signed token, and visitors only get one when `access.playback` allows it (see [Signed (private) videos](#signed-private-videos)).

### Video fields

Point a field at the videos collection:

```ts
import { videoField } from 'payload-video-streaming'

export const Posts: CollectionConfig = {
  slug: 'posts',
  fields: [{ name: 'title', type: 'text' }, videoField({ name: 'heroVideo' })],
}
```

Read it with `depth >= 1`. Every video carries `playback`:

```jsonc
{
  "heroVideo": {
    "id": 1,
    "title": "Launch trailer",
    "provider": "cloudflare",
    "assetId": "ea95132c15732412d22c1476fa83f27a",
    "status": "ready",
    "duration": 42.5,
    "signedPlayback": false,
    "playback": {
      "provider": "cloudflare",
      "assetId": "ea95132c15732412d22c1476fa83f27a",
      "status": "ready",
      "readyToStream": true,
      "signedPlayback": false,
      "signed": false,
      "urls": {
        "hls": "https://customer-xxxx.cloudflarestream.com/ea95…/manifest/video.m3u8",
        "dash": "https://customer-xxxx.cloudflarestream.com/ea95…/manifest/video.mpd",
        "iframe": "https://customer-xxxx.cloudflarestream.com/ea95…/iframe",
        "watch": "https://customer-xxxx.cloudflarestream.com/ea95…/watch",
        "thumbnail": "https://customer-xxxx.cloudflarestream.com/ea95…/thumbnails/thumbnail.jpg"
      }
    }
  }
}
```

`urls.dash` and `urls.watch` are only present for providers that have them (Cloudflare). `urls.downloadMp4` appears once an MP4 download is ready.

The document's fields: `title`, `provider`, `assetId`, `playbackId`, `uploadId`, `status`, `progress`, `readyToStream`, `duration`, `width`, `height`, `size`, `signedPlayback`, `allowedOrigins`, `thumbnailTime` (seconds), `captions`, `downloads`, `error { code, message }`, `meta`, `creator`, `uploadedAt`, `readyAt`, `lastSyncedAt`, `replacedAssetId`, `providerData` (hidden raw payload) and the virtual `playback`. `provider` + `assetId` is unique.

### Video blocks

`videoBlock()` is an ordinary Payload block for layout builders and rich text. It holds a video, an optional caption and the player settings editors choose: autoplay, muted, loop, controls, start time, aspect ratio and default captions. In the admin, each block row shows the video's thumbnail and title. The default slug is `video` and its TypeScript interface is `VideoBlock`.

```ts
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { videoBlock, videoBlockReferences } from 'payload-video-streaming'

fields: [
  // Inline, in any blocks field:
  { name: 'layout', type: 'blocks', blocks: [videoBlock(), /* your blocks */] },

  // Or register it once with `videoPlugin({ videoBlock: true })` and reference it by slug.
  // `videoBlockReferences` returns the right shape for Payload 3 (`blockReferences`) and 4 (`blocks`).
  { name: 'sections', type: 'blocks', ...videoBlockReferences('video') },

  // Lexical takes slugs on both versions (with `videoBlock: true`) or the block itself:
  {
    name: 'content',
    type: 'richText',
    editor: lexicalEditor({
      features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['video'] })],
    }),
  },
]
```

`videoBlock({ slug, defaults, fields, interfaceName, collectionSlug })` changes the slug, the default settings and the fields. See [`examples/video-blocks`](./examples/video-blocks/payload.config.ts).

### Rendering on your site

`payload-video-streaming/react` renders videos in any React app. It has no Payload or Next.js imports, and works in Server and Client Components.

```tsx
import { RichText } from '@payloadcms/richtext-lexical/react'
import { Video, VideoBlock, videoJSXConverters } from 'payload-video-streaming/react'

<Video video={post.heroVideo} />                            // a video field
<VideoBlock block={block} />                                // a block from a blocks field
<RichText data={page.content} converters={({ defaultConverters }) => ({
  ...defaultConverters,
  blocks: { ...defaultConverters.blocks, ...videoJSXConverters().blocks },   // blocks in rich text
})} />
```

By default these render the provider's iframe player, which adds no JavaScript to your page. They apply the block's settings and show a placeholder while a video is still processing. Each provider's iframe takes the player options differently; the mapping is a plain table, `IFRAME_PARAMS`, keyed by provider id.

**Any other player** works too. The plugin doesn't wrap players. A player is just a component that receives `{ source, options, title }`, and `source` has plain URLs:

```tsx
import type { VideoPlayerProps } from 'payload-video-streaming/react'

const MyPlayer = ({ source, options, title }: VideoPlayerProps) => (
  <MediaPlayer src={source.hls} poster={source.poster} autoPlay={options.autoplay} title={title} />
)

<Video video={post.heroVideo} player={MyPlayer} />
<VideoBlock block={block} player={MyPlayer} />
videoJSXConverters({ player: MyPlayer })
```

`source.hls` works with hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer and AVPlayer. `source.dash` (Cloudflare only) works with Shaka Player and dash.js. `source.provider` and `source.assetId` say where the video lives. Ready-made snippets for each player are in [`examples/players`](./examples/players). On any page, `getVideoSource(video)` returns the same source object, so you can build your own markup.

**Videos resolved in the browser.** Two cases are fetched by the browser from the REST API with the visitor's session: an unpopulated relationship (an ID at `depth: 0`), and a private video the server couldn't sign. `Video` does this automatically, and so does the `useVideoSource(video)` hook for your own components. If you render from a Server Component and this can happen, make your player a Client Component.

Other exports: `ClientVideo`, `VideoIframe`, `VideoFrame`, `VideoPlaceholder`, `isVideoSourceExpired`, `videoIframeSrc`, `videoAspectRatio`, `videoDocId`, `blockPlayerOptions`, and the `VideoSource`, `VideoPlayerOptions` and `VideoPlayerComponent` types.

### Signed (private) videos

When `signedPlayback` is on:

- With **local signing**, `playback` contains freshly signed URLs on every read, as long as the reader passes `access.playback`. Local signing means a `signingKey` on Cloudflare and Mux (Mux signs one token per audience: video, poster, animated preview, storyboard), and the token keys on Bunny.
- Without it, reads return `urls: null`. `Video` and `useVideoSource` then call the playback endpoint, which can use the provider's signing API (Cloudflare's rate-limited `/token`; Mux and Bunny have none, so configure their keys). You can also call it yourself:

On **Bunny**, signing is a library setting: when the library uses token authentication every video is signed, and the document's `signedPlayback` shows that read-only. On **Mux**, switching a video between public and signed replaces its playback ID, so old public URLs stop working.

```ts
const res = await fetch(`/api/videos/${id}/playback?expiresIn=600`, { credentials: 'include' })
const { urls, expiresAt } = await res.json()
```

Tokens outlast the video, so they never expire mid-playback. By default a video gets `max(playback.expiresIn, duration × 2 + 10 minutes)`, capped at the provider's maximum (`playback.coverDuration`). Pages that embed signed URLs shouldn't be cached for longer than `playback.expiresIn`.

Downloads of signed videos need a token that allows them. Pass `?downloadable=true`; it's set automatically once an MP4 download is ready.

## REST endpoints

All paths are under `/api/<collectionSlug>` (default `/api/videos`). Collection access control always applies, plus the plugin's `access.*` hooks. A feature the document's provider doesn't support answers **501** with a clear message.

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/upload` | `{ size, filename?, title?, id?, signedPlayback?, provider? }` → `{ id, provider, assetId?, upload }`. Creates or replaces the document; `upload` says where and how the browser sends the file (see below) |
| `POST` | `/import` | `{ url, title?, signedPlayback?, provider? }`: the provider fetches the video from the URL |
| `POST` | `/webhook/:provider` | Webhook receiver for that provider (signature-verified, no session needed). 404 when the provider has no webhook secret configured |
| `GET` | `/:id/playback` | Playback URLs, with a signed token when needed. Query: `expiresIn`, `downloadable` |
| `POST` | `/:id/sync` | Re-fetch status from the provider |
| `POST` | `/sync-pending` | Refresh every document that's still processing (needs collection `update` access). Query: `limit` |
| `GET` | `/:id/captions` | List captions |
| `PUT` | `/:id/captions/:language` | Upload a WebVTT file (multipart `file`, or a raw `text/vtt` body) |
| `POST` | `/:id/captions/:language/generate` | Generate captions with AI |
| `DELETE` | `/:id/captions/:language` | Delete a caption track |
| `GET`/`POST` | `/:id/downloads` | Read or create downloads (`{ type: 'default' \| 'audio' }`) |
| `DELETE` | `/:id/downloads/:type` | Remove a download |
| any | `/providers/:provider/…` | Extra endpoints a provider contributes, if any |

Provider API failures return `502` (or the provider's `404`/`429`) with `{ errors, provider, providerErrors }`.

### Uploading from your own frontend

`upload` is one of three protocols, chosen by the provider:

| `upload.protocol` | Fields | What to do |
| --- | --- | --- |
| `post` | `url`, `fieldName?` | One multipart POST of the file (field `fieldName`, default `file`). Cloudflare, files ≤ `directUploadMaxBytes` |
| `tus` | `uploadUrl?` or `endpoint?`, `headers?`, `metadata?`, `chunkSize?` | Resumable tus upload. Cloudflare, larger files (an existing upload at `uploadUrl`); Bunny, every upload (`endpoint` plus the signed `headers` and `metadata`) |
| `put-chunked` | `url`, `chunkSize`, `headers?` | Sequential PUTs with `Content-Range` headers (`ChunkedUpload` does this). Mux |

In React, `useVideoUpload(api)` handles all three, with pause, resume and cancel:

```tsx
import { createPluginApi, useVideoUpload } from 'payload-video-streaming/client'

const api = createPluginApi('/api', 'videos')
const { start, pause, resume, cancel, state } = useVideoUpload(api)
await start(file, { title: 'My video' })
```

[`examples/custom-upload/vanilla-upload.ts`](./examples/custom-upload/vanilla-upload.ts) does the same without React. A webhook, the sync-pending job or `POST /:id/sync` then moves the document to `ready`.

The admin components are exported too: `Uploader`, `ListUploader`, `VideoField`, `CaptionsManager`, `DownloadsPanel`, `ThumbnailCell`, `VideoBlockLabel`, `ChunkedUpload` and the `VideoApiError` class.

## Server API

```ts
import { getVideo } from 'payload-video-streaming'

const videos = getVideo(payload)

await videos.uploadFile({ file: buffer, filename: 'intro.mp4', data: { title: 'Intro' } })
await videos.importFromUrl({ url: 'https://example.com/video.mp4' })
await videos.createUpload({ size, filename, provider: 'cloudflare' })   // a browser upload + document
await videos.sync(id)                           // refresh from the provider
await videos.syncPending({ limit: 50 })         // refresh everything still processing → { checked, missing, failed }
await videos.adoptExisting({ creator })         // create documents for untracked assets → { created, skipped }
await videos.getPlayback(doc, { expiresIn: 600 })
await videos.getPlayback(doc, { providerOptions: { accessRules: [{ type: 'ip.geoip.country', action: 'allow', country: ['US'] }] } })
videos.provider()                               // the default provider; videos.provider('cloudflare') by id
videos.providers.all                            // every configured provider
```

Inside hooks and endpoints, pass `req` (for example `videos.sync(id, req)`) so writes join the current transaction.

The Cloudflare provider has its own helpers: `videos.provider<CloudflareStreamProvider>('cloudflare').client` is the typed Stream REST client, and `.signToken(uid, opts)` signs a token. Framework-agnostic helpers with no Payload dependency, such as `StreamClient`, URL builders, `signStreamToken` and `verifyWebhookSignature`, are exported from `payload-video-streaming/cloudflare`.

### Writing a provider

Providers implement the `VideoProvider` interface exported from the package root: uploads, asset reads and updates, playback URLs, and optional captions, downloads and webhooks, with a `capabilities` object that the core reads to gate the admin and endpoints. Cloudflare's implementation (`src/providers/cloudflare/provider.ts`) is the reference.

## Local development (no containers, no provider account)

```bash
bun install          # installs only; everything else runs on Node
npm run dev          # http://payload-video-streaming.localhost/admin (auto-login dev@payloadcms.com / test)
npm run dev:direct   # same, without portless: http://localhost:3000/admin
```

`npm run dev` runs through [portless](https://github.com/vercel-labs/portless), so the app has a stable named URL instead of a port and never collides with other dev servers. The fake provider gets its own route, `fake.payload-video-streaming.localhost`. Git worktrees get their own subdomain automatically.

- The first run starts the portless proxy. By default it serves HTTPS on port 443, which asks for `sudo` once to trust a local certificate authority. For plain HTTP without `sudo`, start it yourself first: `npx portless proxy start --unprivileged`.
- `PORTLESS=0 npm run dev` (or `npm run dev:direct`) skips portless.
- The E2E suite doesn't use portless. It picks free ports and its own Next.js build directory, so it can run while `npm run dev` is up.

`npm run dev` starts the Next.js dev app on a **SQLite file**. `VIDEO_PROVIDER` picks the provider: `cloudflare` (default), `mux` or `bunny`. If `.env` has no credentials for it, or you set `VIDEO_FAKE=1`, it also starts the **fake provider**, an in-memory emulator of the provider's API, upload endpoints and delivery. Put real credentials in `.env` (see `.env.example`) to develop against the real service.

Use the fake in your own app or tests:

```ts
import { cloudflareStream } from 'payload-video-streaming/cloudflare'
import { startFakeCloudflareStream } from 'payload-video-streaming/testing'

const fake = await startFakeCloudflareStream()
videoPlugin({ providers: [cloudflareStream(fake.providerOptions)] })
// fake.setStatus(assetId, 'ready'), fake.buildWebhook(assetId, secret), fake.requests, await fake.stop()
```

Every fake has the same `FakeProviderServer` shape (`providerOptions`, `addAsset`, `setStatus`, `simulateUpload`, `buildWebhook`, `localSigningOptions`, `requests`, `stop`…), and `startFake('cloudflare' | 'mux' | 'bunny')` picks one by id. All three can serve real HLS media (`hlsFixtureDir`) so custom players can be tested against them. You can also run one standalone: `npx payload-video-streaming-fake --provider mux --port 4870` (or `npx payload-video-streaming fake …`). It prints the options to pass to the provider factory. Behind a proxy, pass the public URL it should hand out with `--public-url`.

## Testing

```bash
npm run test:unit                    # pure modules (client, signing, webhooks, URLs, options, registry)
npm run test:int                     # real Payload + fake provider; TEST_DB=sqlite|mongodb|postgres, TEST_PROVIDER=cloudflare|mux|bunny
npm run test:e2e                     # Playwright admin UI and frontend against the fake; VIDEO_PROVIDER=cloudflare|mux|bunny
npm run test:live                    # real provider APIs, each only when its credentials are in .env; cleans up after itself
npm run test:payload3                # the whole suite against Payload 3 (honours TEST_PROVIDER / VIDEO_PROVIDER)
npm run cleanup:live                 # delete leftover live-test videos (cleanup:live:mux, cleanup:live:bunny for the others)
```

MongoDB (`mongodb-memory-server`) and Postgres (`embedded-postgres`) run as local processes, so no Docker is needed. See [TESTING.md](./TESTING.md).

## Notes

- A video is playable only when `readyToStream` is `true`. Encoding usually takes seconds to a few minutes.
- Cloudflare: `maxDurationSeconds` reserves storage minutes until an upload completes or its URL expires.
- Cloudflare allows **one webhook URL per account**. If several environments share an account, use separate accounts or rely on the sync-pending job.
- Cloudflare's `/token` API is rate-limited. Configure a `signingKey` for production traffic.
- Mux fetches uploaded caption files from a URL, so the plugin serves them at a signed, one-hour URL (`GET /api/videos/caption-source/…`). Mux must be able to reach your server, so this doesn't work from localhost.
- Mux: an asset only exists once the upload finishes, so a video's `assetId` is empty until then (the document links to the upload by `uploadId`).
- Bunny: there's no file-replace API, so "Replace video" creates a new Bunny video and deletes the old one once the new one is ready (as on the other providers).
- Replacing a video keeps the original until the replacement is ready, so a cancelled upload never loses the original.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup and guidelines, and [ROADMAP.md](./ROADMAP.md) for planned features. Report security problems privately as described in [SECURITY.md](./SECURITY.md).

## License

MIT
