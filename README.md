# payload-cf-stream

[![CI](https://github.com/BarakChamo/payload-cf-stream/actions/workflows/ci.yml/badge.svg)](https://github.com/BarakChamo/payload-cf-stream/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

[Cloudflare Stream](https://developers.cloudflare.com/stream/) video uploads, playback URLs and access control for **Payload CMS 3 and 4 (beta)**.

Stream is not file storage (that's R2, which Payload already supports). Stream ingests a video, encodes it, and serves it as adaptive HLS/DASH with a player, thumbnails, captions and downloads, optionally behind signed tokens. This plugin connects Payload to that workflow:

- **A `cf-stream-videos` collection.** Each document is backed by a Stream video. Status, duration and dimensions are kept in sync.
- **Direct-from-browser uploads.** Bytes never pass through your server. Small files use a single POST; large files use a resumable **tus** upload with pause and resume.
- **Admin UI:**
  - drag and drop upload with progress
  - live processing status
  - an embedded player
  - "Replace video"
  - an import-from-URL button
  - list thumbnails
  - caption management (upload `.vtt` or generate with AI)
  - MP4 and audio download toggles
- **Playback URLs everywhere.** A virtual `playback` field adds HLS, DASH, iframe, watch and thumbnail URLs to every REST, GraphQL and Local API read, including through relationships.
- **Signed URLs and private videos.** Turn on `requireSignedURLs` per video. Tokens are self-signed locally with RS256 when you configure a signing key, or minted through Cloudflare's token API otherwise. Access rules (country, IP) and a `playback` access hook are supported.
- **Webhooks are optional.** HMAC-verified notifications update documents the moment encoding finishes. Without them, the admin UI polls while a video is open, and a built-in **sync-pending** job (or `POST /sync-pending` from any cron) settles everything else. See [Keeping status in sync](#keeping-status-in-sync).
- **Adopt an existing account.** `adoptExisting()` creates documents for videos already in your Cloudflare account.
- **Import by URL and a server API**, for example `getCFStream(payload).uploadFile(buffer)`.
- **Two-way sync.** Editing `requireSignedURLs`, `allowedOrigins`, the poster position, the title or `meta` in Payload pushes the change to Cloudflare. Deleting a document deletes the Stream video.
- **Database-agnostic.** Works with the SQLite, Postgres and MongoDB adapters and only uses portable field types. Every nested write passes `req`, so it joins your transaction.
- **Easy local development.** A built-in **fake Cloudflare Stream server** lets you develop and test without an account, containers or network access.

> **Examples:** see [`examples/`](./examples) for private members-only videos, webhook-free sync, frontend players, custom upload UIs, server scripts and testing with the fake server.

> The plugin has been tested against Payload `4.0.0-beta.12` and `3.94.2`, on SQLite, Postgres and MongoDB, and against the live Cloudflare API. See [TESTING.md](./TESTING.md).

## Requirements

| | |
| --- | --- |
| Payload | `^3.94.0` or `^4.0.0-beta.12` (the same package works for both) |
| Node | Whatever your Payload version requires (v4: `^24.22.3 \|\| >=26.13.1`) |
| Cloudflare | An account with **Stream** enabled (paid, billed by storage minutes) and an API token |

## Install

The package isn't on npm yet. Install the tarball attached to a [GitHub release](https://github.com/BarakChamo/payload-cf-stream/releases):

```bash
npm install https://github.com/BarakChamo/payload-cf-stream/releases/download/v0.1.0/payload-cf-stream-0.1.0.tgz
# or pnpm add / bun add / yarn add with the same URL
```

Imports use the package name, `payload-cf-stream`, either way.

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { cfStreamPlugin } from 'payload-cf-stream'

export default buildConfig({
  // ...
  plugins: [
    cfStreamPlugin({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
      apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
      webhook: { secret: process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET },
    }),
  ],
})
```

Then regenerate the admin import map so Payload can find the plugin's admin components:

```bash
npx payload generate:importmap
```

Or load every option from environment variables:

```ts
import { cfStreamOptionsFromEnv, cfStreamPlugin } from 'payload-cf-stream'

plugins: [cfStreamPlugin(cfStreamOptionsFromEnv({ upload: { maxDurationSeconds: 1800 } }))]
```

## Cloudflare setup

1. **Account ID.** Log in to the dashboard and pick the account. The 32-character hex string in the URL (`dash.cloudflare.com/<ACCOUNT_ID>/…`) is the account ID.
2. **Enable Stream** and buy storage minutes: **Media → Stream**. Uploads fail with error `10011 Storage capacity exceeded` until the account has storage minutes.
3. **API token.** Go to **My Profile → API Tokens → Create Custom Token** and set:
   - Permissions: **Account · Stream · Edit**
   - Account Resources: **Include → your account**
4. *Optional:* **Customer code.** This is the `XXXX` in `customer-XXXX.cloudflarestream.com`. The plugin discovers it from API responses automatically, so you only need to set it to avoid an extra API call.
5. *Optional:* **Signing key** for signed URLs at scale. Run this once:
   ```bash
   curl -X POST -H "Authorization: Bearer $TOKEN" \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/keys
   ```
   Store `result.id` and `result.pem` as `CLOUDFLARE_STREAM_SIGNING_KEY_ID` and `CLOUDFLARE_STREAM_SIGNING_KEY_PEM`. The base64 PEM can be used as returned. Cloudflare only shows the PEM once.
6. *Optional:* **Webhook.** Each account has **one** webhook URL. Register yours and keep the secret it returns:
   ```bash
   curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"notificationUrl":"https://your-site.com/api/cf-stream-videos/webhook"}' \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/webhook
   ```
   Set `result.secret` as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`. Cloudflare can't call localhost. That's fine, because the admin UI polls for status during development.

### Environment variables

| Variable | Option |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `accountId` (required) |
| `CLOUDFLARE_STREAM_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) | `apiToken` (required) |
| `CLOUDFLARE_STREAM_CUSTOMER_CODE` | `customerCode` |
| `CLOUDFLARE_STREAM_DELIVERY_BASE_URL` | `deliveryBaseUrl` |
| `CLOUDFLARE_STREAM_API_BASE_URL` | `apiBaseUrl` |
| `CLOUDFLARE_STREAM_WEBHOOK_SECRET` | `webhook.secret` |
| `CLOUDFLARE_STREAM_SYNC_CRON` | `syncPendingTask.cron` (e.g. `*/5 * * * *`) |
| `CLOUDFLARE_STREAM_SIGNING_KEY_ID` + `CLOUDFLARE_STREAM_SIGNING_KEY_PEM` (or `_JWK`) | `signingKey` |
| `CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS` | `upload.requireSignedURLs` |
| `CLOUDFLARE_STREAM_MAX_DURATION_SECONDS` | `upload.maxDurationSeconds` |
| `CLOUDFLARE_STREAM_ALLOWED_ORIGINS` (comma-separated) | `upload.allowedOrigins` |
| `CLOUDFLARE_STREAM_WATERMARK_UID` | `upload.watermarkUID` |
| `CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS` | `playback.expiresIn` |

## Options

| Option | Default | Description |
| --- | --- | --- |
| `accountId` | (required) | Cloudflare account ID |
| `apiToken` | (required) | API token with Stream:Edit |
| `customerCode` | auto | `customer-<code>.cloudflarestream.com` |
| `deliveryBaseUrl` | (none) | Base URL for playback URLs, e.g. a custom or regional hostname. Overrides `customerCode` |
| `apiBaseUrl` | `https://api.cloudflare.com/client/v4` | Override for API gateways or proxies (or the fake server) |
| `collection.slug` | `cf-stream-videos` | Collection slug |
| `collection.adminGroup` | (none) | Admin sidebar group |
| `collection.override` | (none) | `(collection) => collection`: last chance to change the generated collection (access, fields, hooks…) |
| `access.upload` | collection `create` (or `update` when replacing) | Extra check for creating uploads and imports |
| `access.playback` | collection `read` | Extra check before handing out signed playback tokens |
| `access.manage` | collection `update` | Extra check for captions, downloads and sync |
| `upload.maxDurationSeconds` | `3600` | Cloudflare rejects longer videos (max 36000). Storage is reserved for this duration until the upload completes |
| `upload.directUploadMaxBytes` | 200 MB | Files above this use resumable tus uploads |
| `upload.tusChunkSize` | 50 MiB | Normalised to Cloudflare's rules (5–200 MiB, multiple of 256 KiB) |
| `upload.requireSignedURLs` | `false` | Default for new videos |
| `upload.allowedOrigins` | `[]` | Hostnames allowed to embed new videos |
| `upload.expiryMinutes` | `360` | How long an upload URL stays valid |
| `upload.creator` | uploading user's ID | `(req) => string` stored as Cloudflare `creator` |
| `upload.thumbnailTimestampPct` | (none) | Default poster frame (0–1) |
| `upload.watermarkUID` | (none) | Watermark profile applied to new uploads |
| `upload.scheduledDeletionDays` | (none) | Auto-delete new videos after N days |
| `signingKey` | (none) | `{ keyId, pem \| jwk }` for local token signing |
| `playback.expiresIn` | `3600` | Signed token lifetime in seconds (max 86400) |
| `playback.accessRules` | (none) | Default [access rules](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/) embedded in tokens |
| `playback.populateOnRead` | `true` | Adds the virtual `playback` field on reads |
| `playback.iframe` / `playback.thumbnail` | (none) | Default iframe player and thumbnail options |
| `webhook.secret` | (none) | Turns on the webhook endpoint |
| `syncPendingTask` | `false` | `true` registers the `cfStreamSyncPending` Payload jobs task (queue or run it yourself) |
| `syncPendingTask.cron` | (none) | How often to sync pending videos, e.g. `'*/5 * * * *'` (5 fields, or 6 with seconds). Adds the schedule and a `jobs.autoRun` entry, so nothing else is needed |
| `syncPendingTask.queue` | `cf-stream` | Jobs queue for the schedule and autoRun entry |
| `syncPendingTask.autoRun` | `true` with `cron` | Set `false` if you run jobs yourself (a worker or `/api/payload-jobs/run`) |
| `syncPendingTask.schedule` | (none) | Full Payload jobs `schedule` array; overrides `cron`/`queue` |
| `syncPendingTask.batchSize` / `.slug` | `50` / `cfStreamSyncPending` | Documents per run / task slug |
| `webhook.toleranceSeconds` | `300` | Maximum signature age |
| `deleteFromCloudflare` | `true` | Delete the Stream video when its document is deleted |
| `disabled` | `false` | Keeps the schema but turns off endpoints, hooks and UI |

### Keeping status in sync

Cloudflare encodes videos asynchronously, so each document needs to hear when its video becomes `ready` (or fails). Pick whatever fits your deployment; **none of these are required for uploads or playback to work**:

| Mechanism | When it runs | Setup |
| --- | --- | --- |
| Admin polling | While an editor has the video open | None |
| Webhook | The moment Cloudflare finishes | Register the URL and set `webhook.secret` ([Cloudflare setup](#cloudflare-setup)). One URL per account |
| Sync-pending job | On your cron | `syncPendingTask: { cron: '*/5 * * * *' }` (or `CLOUDFLARE_STREAM_SYNC_CRON`) |
| `POST /api/cf-stream-videos/sync-pending` | Whenever you call it | Any external cron, authenticated as a user with `update` access (e.g. an API key). `?limit=` up to 500 |
| `getCFStream(payload).syncPending()` | From your own code | None |

Sync-pending only fetches documents that aren't `ready` or `error` yet, oldest update first. If a video has disappeared from Cloudflare (for example, an upload URL that expired unused), its document is marked `error` with code `notFound`.

```ts
// Webhook-free: settle processing videos every minute
cfStreamPlugin({ ...credentials, syncPendingTask: { cron: '* * * * *' } })

// You already run Payload jobs elsewhere (worker, /api/payload-jobs/run): only schedule it
cfStreamPlugin({ ...credentials, syncPendingTask: { autoRun: false, cron: '*/5 * * * *', queue: 'default' } })
```

`cron` adds the task's schedule and a `jobs.autoRun` entry for its queue, alongside any `autoRun` you already have. That suits long-running servers. Payload starts its crons with the first admin or API request; standalone scripts need `getPayload({ config, cron: true })`. On serverless hosts, call the endpoint from a scheduled function instead.

### Regions and data localization

Cloudflare Stream has **no per-video region or jurisdiction setting** in its API. Videos are stored and delivered from Cloudflare's global network. The plugin exposes every endpoint it talks to, so it works with any regional or proxied setup:

- `apiBaseUrl`: route API calls through a gateway or proxy.
- `deliveryBaseUrl`: serve playback from a custom or regional hostname.

Account-level data localization (Cloudflare's [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/get-started/), EU/US) is configured in the Cloudflare dashboard, not through Stream. Cloudflare's [GraphQL datasets reference](https://developers.cloudflare.com/data-localization/metadata-boundary/graphql-datasets/) lists the Stream analytics datasets (`streamMinutesViewedAdaptiveGroups`, `videoPlaybackEventsAdaptiveGroups`, …) as **US only**, so an EU boundary returns empty Stream analytics. Check Cloudflare's current documentation for your compliance needs.

## Using videos in your content

Point a field at the videos collection:

```ts
import { cfStreamVideoField } from 'payload-cf-stream'

export const Posts: CollectionConfig = {
  slug: 'posts',
  fields: [{ name: 'title', type: 'text' }, cfStreamVideoField({ name: 'heroVideo' })],
}
```

Read it with `depth >= 1`. Every video carries `playback`:

```jsonc
{
  "heroVideo": {
    "id": 1,
    "title": "Launch trailer",
    "status": "ready",
    "duration": 42.5,
    "streamUID": "ea95132c15732412d22c1476fa83f27a",
    "requireSignedURLs": false,
    "playback": {
      "uid": "ea95132c15732412d22c1476fa83f27a",
      "readyToStream": true,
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

Render it with the Cloudflare player:

```tsx
<iframe
  src={video.playback.urls.iframe}
  allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
  allowFullScreen
  style={{ aspectRatio: '16/9', border: 0, width: '100%' }}
/>
```

You can also use `urls.hls` with any HLS player (hls.js, video.js, Safari's native `<video>`).

### Signed (private) videos

When `requireSignedURLs` is on:

- With a **`signingKey`**, `playback` contains freshly signed URLs on every read, as long as the reader passes `access.playback`.
- Without one, reads return `urls: null`. Call the playback endpoint instead, which mints a token through Cloudflare's rate-limited token API:

```ts
const res = await fetch(`/api/cf-stream-videos/${id}/playback?expiresIn=600`, { credentials: 'include' })
const { urls, expiresAt } = await res.json()
```

Downloads of signed videos need a token with `downloadable: true`. Pass `?downloadable=true`; it's set automatically once an MP4 download is ready.

## REST endpoints

All paths are under `/api/<collectionSlug>`. Collection access control always applies, plus the plugin's `access.*` hooks.

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/upload` | `{ size, filename?, title?, id?, requireSignedURLs? }` → `{ id, uid, method: 'post' \| 'tus', uploadURL, tusChunkSize? }`. Creates or replaces the document and returns a one-time Cloudflare upload URL |
| `POST` | `/import` | `{ url, title?, requireSignedURLs? }`: Cloudflare fetches the video from the URL |
| `POST` | `/webhook` | Cloudflare webhook receiver (HMAC-verified, no session needed) |
| `GET` | `/:id/playback` | Playback URLs, with a signed token when needed. Query: `expiresIn`, `downloadable` |
| `POST` | `/:id/sync` | Re-fetch status from Cloudflare |
| `POST` | `/sync-pending` | Refresh every document that's still processing (needs collection `update` access). Query: `limit` |
| `GET` | `/:id/captions` | List captions |
| `PUT` | `/:id/captions/:language` | Upload a WebVTT file (multipart `file`, or a raw `text/vtt` body) |
| `POST` | `/:id/captions/:language/generate` | Generate captions with AI |
| `DELETE` | `/:id/captions/:language` | Delete a caption track |
| `GET`/`POST` | `/:id/downloads` | Read or create downloads (`{ type: 'default' \| 'audio' }`) |
| `DELETE` | `/:id/downloads/:type` | Remove a download |

### Uploading from your own frontend

```ts
import { Upload } from 'tus-js-client'

const res = await fetch('/api/cf-stream-videos/upload', {
  body: JSON.stringify({ filename: file.name, size: file.size }),
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  method: 'POST',
})
const { id, method, uploadURL, tusChunkSize } = await res.json()

if (method === 'post') {
  const form = new FormData()
  form.append('file', file)
  await fetch(uploadURL, { body: form, method: 'POST' })
} else {
  await new Promise((resolve, reject) =>
    new Upload(file, { chunkSize: tusChunkSize, onError: reject, onSuccess: resolve, uploadUrl: uploadURL }).start(),
  )
}
// A webhook, the sync-pending job or POST /:id/sync will move the document to `ready`.
```

The React upload hook and components are also exported: `import { useStreamUpload, Uploader, createPluginApi } from 'payload-cf-stream/client'`.

## Server API

```ts
import { getCFStream } from 'payload-cf-stream'

const stream = getCFStream(payload)

await stream.uploadFile({ file: buffer, filename: 'intro.mp4', data: { title: 'Intro' } }) // ≤200MB POST, larger via tus
await stream.importFromUrl({ url: 'https://example.com/video.mp4' })
await stream.createUpload({ size, filename })   // one-time browser upload URL + document
await stream.sync(id)                           // refresh from Cloudflare
await stream.syncPending({ limit: 50 })         // refresh everything still processing → { checked, missing, failed }
await stream.adoptExisting({ creator })         // create documents for untracked Cloudflare videos → { created, skipped }
await stream.getPlayback(doc, { expiresIn: 600, accessRules: [{ type: 'ip.geoip.country', action: 'allow', country: ['US'] }] })
await stream.signToken(uid, { downloadable: true })
stream.client                                   // the low-level typed Cloudflare Stream client
```

Inside hooks and endpoints, pass `req` (for example `stream.sync(id, req)`) so writes join the current transaction.

Framework-agnostic helpers with no Payload dependency, such as the client, URL builders, token signing and webhook verification, are available from `payload-cf-stream/cloudflare`.

## Local development (no containers, no Cloudflare account)

```bash
bun install          # or npm/pnpm
npm run dev          # http://payload-cf-stream.localhost/admin (auto-login dev@payloadcms.com / test)
npm run dev:direct   # same, without portless: http://localhost:3000/admin
```

`npm run dev` runs through [portless](https://github.com/vercel-labs/portless), so the app has a stable named URL instead of a port and never collides with other dev servers. The fake Stream server gets its own route, `fake.payload-cf-stream.localhost`. Git worktrees get their own subdomain automatically, e.g. `fix-ui.payload-cf-stream.localhost`.

- The first run starts the portless proxy. By default it serves HTTPS on port 443, which asks for `sudo` once to trust a local certificate authority. For plain HTTP without `sudo`, start it yourself first: `npx portless proxy start --unprivileged`.
- `PORTLESS=0 npm run dev` (or `npm run dev:direct`) skips portless.
- The E2E suite doesn't use portless. It picks free ports and its own Next.js build directory, so it can run while `npm run dev` is up.

`npm run dev` starts the Next.js dev app on a **SQLite file**. If `.env` has no Cloudflare credentials, or you set `CF_STREAM_FAKE=1`, it also starts the **fake Stream server**, an in-memory emulator of the API, the upload endpoints (basic and tus) and delivery. Put real credentials in `.env` (see `.env.example`) to develop against Cloudflare.

Use the fake in your own app or tests:

```ts
import { startFakeStream } from 'payload-cf-stream/testing'

const fake = await startFakeStream()
cfStreamPlugin({
  accountId: fake.accountId,
  apiToken: fake.apiToken,
  apiBaseUrl: fake.apiBaseUrl,
  deliveryBaseUrl: fake.deliveryBaseUrl,
})
// fake.setState(uid, 'ready'), fake.buildWebhook(uid, secret), fake.requests, await fake.stop()
```

You can also run it standalone with `npx payload-cf-stream-fake --port 4870`. Behind a proxy, pass the public URL it should hand out: `portless fake.myapp npx payload-cf-stream-fake --public-url http://fake.myapp.localhost` (it reads `PORT` from portless).

## Testing

```bash
npm run test:unit                    # pure modules (client, signing, webhooks, URLs, options)
npm run test:int                     # real Payload + fake Cloudflare; TEST_DB=sqlite|mongodb|postgres
npm run test:e2e                     # Playwright admin UI against the fake (E2E_REAL_CLOUDFLARE=1 for real)
npm run test:live                    # real Cloudflare API (needs .env); cleans up after itself
                                     # CF_STREAM_LIVE_WEBHOOK_TUNNEL=true adds real webhook delivery via a cloudflared quick tunnel
npm run test:payload3                # the whole suite against Payload 3
npm run cleanup:live                 # delete any leftover live-test videos
```

MongoDB (`mongodb-memory-server`) and Postgres (`embedded-postgres`) run as local processes, so no Docker is needed.

## Notes

- A video is playable only when `readyToStream` is `true`. Encoding usually takes seconds to a few minutes.
- `maxDurationSeconds` reserves storage minutes until an upload completes or its URL expires.
- Cloudflare allows **one webhook URL per account**. If several environments share an account, use separate accounts or rely on the sync-pending job.
- Cloudflare's `/token` API is rate-limited. Configure a `signingKey` for production traffic.
- Replacing a video keeps the original until the replacement is ready, so a cancelled upload never loses the original.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup and guidelines, and [ROADMAP.md](./ROADMAP.md) for planned features. Report security problems privately as described in [SECURITY.md](./SECURITY.md).

## License

MIT
