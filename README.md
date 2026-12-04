# payload-video-streaming

[![npm](https://img.shields.io/npm/v/payload-video-streaming.svg)](https://www.npmjs.com/package/payload-video-streaming) [![CI](https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml/badge.svg)](https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Video streaming for **Payload CMS 3 and 4**: upload from the admin straight to **Cloudflare Stream**, **Mux** or **Bunny Stream**, track encoding, and play videos on your site with the provider's player or any HLS player.

- **One `videos` collection for every provider:** status, duration and size stay in sync, and several providers can be configured at once.
- **Uploads go straight from the browser to the provider.** Video bytes never pass through your server, and large files resume after interruptions.
- **An admin UI for videos:** drag-and-drop upload (one or many files) with progress, live processing status, preview player, replace, import from URL, captions (upload or AI) and downloads. Editors can also upload straight from any video field.
- **Member uploads:** let your site's users upload their own videos, with ownership, review before publishing, size, type and quota limits, a drop-in upload form, and hooks for when a video is ready.
- **Video blocks and React components** for layout builders and Lexical rich text, with no player lock-in.
- **Private videos:** signed playback tokens, with an access hook that decides who gets them.
- **Webhooks optional:** status can come from webhooks, admin polling or a scheduled sync job.
- **Small install:** providers are called over REST with `fetch`, and no provider SDK is installed. A built-in fake provider server lets you develop and test without an account.

**Contents:**
- [Quick start](#quick-start)
- [Provider setup](#provider-setup)
- [What each provider supports](#what-each-provider-supports)
- [Using videos](#using-videos)
- [Uploading](#uploading)
- [Keeping status in sync](#keeping-status-in-sync)
- [Examples](#examples)
- [Local development](#local-development)
- Documentation:
  - [Configuration reference](./docs/configuration.md)
  - [Member uploads](./docs/member-uploads.md)
  - [Webhooks](./docs/webhooks.md)
  - [API reference](./docs/api.md)
  - [Cloudflare Stream](#cloudflare-stream), [Mux](./docs/providers/mux.md) and [Bunny Stream](./docs/providers/bunny.md) guides

> **Coming from `payload-cf-stream`?** This package is its successor. See [Migrating from payload-cf-stream](./docs/migrating-from-payload-cf-stream.md).

## Quick start

**Requirements:** Payload `^3.94.0` or `^4.0.0-beta.12` (one package for both), the Node version your Payload needs, and an account with one of the providers.

**1. Install**

```bash
npm install payload-video-streaming   # or pnpm add / yarn add / bun add
```

**2. Add the plugin** with a provider. This example uses Cloudflare Stream; [Mux](#mux) and [Bunny Stream](#bunny-stream) work the same way.

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { videoField, videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'

export default buildConfig({
  collections: [
    // Reference videos from your own collections:
    { slug: 'posts', fields: [{ name: 'title', type: 'text' }, videoField({ name: 'heroVideo' })] },
  ],
  plugins: [
    videoPlugin({
      providers: [
        cloudflareStream({
          accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
          apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
        }),
      ],
    }),
  ],
})
```

Or set the provider's environment variables and use `videoPlugin(videoOptionsFromEnv())`, which configures every provider it finds ([variables](./docs/configuration.md#environment-variables)).

**3. Regenerate the admin import map**, so Payload finds the plugin's admin components:

```bash
npx payload generate:importmap
```

Upload a video under **Videos** in the admin. While it's processing, the page updates on its own.

**4. Render it on your site:**

```tsx
import { Video } from 'payload-video-streaming/react'

const post = await payload.findByID({ collection: 'posts', id, depth: 1 })

<Video video={post.heroVideo} />   // the provider's player; or pass player={YourPlayer}
```

The videos collection uses Payload's default access, so only logged-in users can read videos. For a public site, set `collection: { access: { read: () => true } }`; see [Who can see videos](#who-can-see-videos).

## Provider setup

### Cloudflare Stream

1. **Account ID:** the 32-character hex string in the dashboard URL (`dash.cloudflare.com/<ACCOUNT_ID>/…`).
2. **Enable Stream** (**Media → Stream**) and buy storage minutes. Until then, uploads fail with `10011 Storage capacity exceeded`.
3. **API token:** **My Profile → API Tokens → Create Custom Token**, with permission **Account · Stream · Edit** and **Include → your account**.
4. *Optional:* the **customer code**, the `XXXX` in `customer-XXXX.cloudflarestream.com`. The provider discovers it automatically; setting it saves one API call.
5. *Optional, for signed URLs at scale:* a **signing key**. Cloudflare shows its PEM only once:
   ```bash
   curl -X POST -H "Authorization: Bearer $TOKEN" \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/keys
   ```
   Store `result.id` and `result.pem` (usable as returned) as `CLOUDFLARE_STREAM_SIGNING_KEY_ID` and `CLOUDFLARE_STREAM_SIGNING_KEY_PEM`.
6. *Optional:* a **webhook**. Each account has **one** webhook URL. Register yours, and set the printed secret as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`:
   ```bash
   npx payload-video-streaming webhooks --url https://your-site.com --register cloudflare
   ```
   Cloudflare can't call localhost, so in development the admin polls for status instead (or see [Webhooks → Local development](./docs/webhooks.md#local-development)).

### Mux

1. Create an **access token** for your environment with **Mux Video: Read and Write**. Add **System: Write** if you want [`setup-mux.ts`](./examples/server-scripts/setup-mux.ts) to create a signing key for you.
2. *Optional, for signed playback:* a **signing key** (Settings → Signing keys). Keep its id and base64 private key. Mux has no API that issues tokens, so without a key, signed videos have no playback URLs.
3. *Optional:* a **webhook** (Settings → Webhooks) pointing at `https://your-site.com/api/videos/webhook/mux`. Set its signing secret as `MUX_WEBHOOK_SECRET`. See [Webhooks](./docs/webhooks.md).

```ts
import { muxVideo } from 'payload-video-streaming/mux'

videoPlugin({ providers: [muxVideo({ tokenId: process.env.MUX_TOKEN_ID!, tokenSecret: process.env.MUX_TOKEN_SECRET! })] })
```

More on uploads, signed playback, captions and limits: [docs/providers/mux.md](./docs/providers/mux.md).

### Bunny Stream

1. Create a **video library** (Stream → Add video library). Its **API** page shows the **library ID**, **API key** and **CDN hostname** (`vz-….b-cdn.net`).
2. *Optional, for private videos:* turn on **embed view token authentication** and/or **CDN token authentication**, and pass their keys as `embedTokenKey` / `cdnTokenKey`. On Bunny this applies to the whole library.
3. *Optional:* set the library's **webhook URL** (Stream → your library → API) to `https://your-site.com/api/videos/webhook/bunny`, and pass the library's **Read-Only API key** as `webhook.secret` (`BUNNY_STREAM_WEBHOOK_SECRET`). See [Webhooks](./docs/webhooks.md).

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

> [!IMPORTANT]
> **Bunny's standard encoding queue can be slow.** On a new library (tested 2026-12-03), uploads and URL imports sat at "processing, 0%" for over 15 minutes before encoding started. With **Premium encoding** turned on, the same files were ready in under a minute. The plugin only reports what Bunny says, so a video at 0% is waiting for Bunny, not failing. Check the library's encoding tier before you go live.

> [!NOTE]
> **"Block direct URL file access"** (Bunny library security) makes the CDN answer `403` to requests without a `Referer`. Players on your web pages are fine, because browsers send one. Server-side fetches, native apps and pages with `referrer-policy: no-referrer` aren't. For those, turn the setting off or use token authentication.

More on signing, webhooks and limits: [docs/providers/bunny.md](./docs/providers/bunny.md).

## What each provider supports

The admin shows only what a document's provider can do. Endpoints for unsupported features answer `501`.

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
| Tested against a real account | ✓ | ✓ | ✓ |

Tested on Payload `4.0.0-beta.12` and `3.94.2`, with SQLite, Postgres and MongoDB ([TESTING.md](./TESTING.md)).

## Using videos

### Who can see videos

The videos collection uses Payload's default access unless you set your own: only logged-in users can read, create, update or delete videos. For a public site, let visitors read them:

```ts
videoPlugin({
  // ...
  collection: { access: { read: () => true } }, // any Payload access functions; unset operations keep the defaults
})
```

Being able to read a private video's document isn't enough to watch it. Videos with `signedPlayback` only play with a signed token, and visitors get one only when `access.playback` allows it (see [Signed (private) videos](#signed-private-videos)).

### Video fields

`videoField()` is a relationship to the videos collection. Read it with `depth >= 1`, and every video carries a virtual `playback` field with its URLs:

```jsonc
{
  "heroVideo": {
    "id": 1,
    "title": "Launch trailer",
    "provider": "cloudflare",
    "status": "ready",
    "duration": 42.5,
    "playback": {
      "readyToStream": true,
      "signed": false,
      "urls": {
        "hls": "https://customer-xxxx.cloudflarestream.com/ea95…/manifest/video.m3u8",
        "iframe": "https://customer-xxxx.cloudflarestream.com/ea95…/iframe",
        "thumbnail": "https://customer-xxxx.cloudflarestream.com/ea95…/thumbnails/thumbnail.jpg"
        // dash and watch (Cloudflare), animated, downloadMp4 when available
      }
    }
  }
}
```

The URLs appear in every REST, GraphQL and Local API read, including through relationships.

Document fields:
- **Identity:** `title`, `provider`, `assetId`, `playbackId`, `uploadId`. The pair `provider` + `assetId` is unique.
- **Processing:** `status`, `progress`, `readyToStream`, `error { code, message }`.
- **Media:** `duration`, `width`, `height`, `size`.
- **Playback:** `signedPlayback`, `allowedOrigins`, `thumbnailTime` (seconds), `captions`, `downloads`.
- **Bookkeeping:** `meta`, `creator`, `uploadedAt`, `readyAt`, `lastSyncedAt`, `replacedAssetId`, and `providerData` (hidden raw payload).

### Video blocks

`videoBlock()` is an ordinary Payload block for layout builders and Lexical rich text. It holds a video, an optional caption and the player settings an editor chooses: autoplay, muted, loop, controls, start time, aspect ratio and default captions. In the admin, each block row shows the video's thumbnail and title.

```ts
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { videoBlock, videoBlockReferences } from 'payload-video-streaming'

fields: [
  // Inline, in any blocks field:
  { name: 'layout', type: 'blocks', blocks: [videoBlock(), /* your blocks */] },

  // Or register it once with `videoPlugin({ videoBlock: true })` and reference it by slug.
  // `videoBlockReferences` returns the right shape for Payload 3 (`blockReferences`) and 4 (`blocks`).
  { name: 'sections', type: 'blocks', ...videoBlockReferences('video') },

  // Lexical takes the slug on both versions (with `videoBlock: true`), or the block itself:
  {
    name: 'content',
    type: 'richText',
    editor: lexicalEditor({
      features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['video'] })],
    }),
  },
]
```

`videoBlock({ slug, defaults, fields, interfaceName, collectionSlug })` changes the slug, the default settings and the fields. The default slug is `video`, and the TypeScript interface is `VideoBlock`. See [`examples/video-blocks`](./examples/video-blocks/payload.config.ts).

### Rendering on your site

`payload-video-streaming/react` renders videos in any React app, in Server and Client Components. It doesn't import Payload or Next.js.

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

By default these render the provider's iframe player, which adds no JavaScript to your page. They apply the block's settings and show a placeholder while a video is still processing.

**Use any player.** A player is just a component that receives `{ source, options, title }`, where `source` holds plain URLs:

```tsx
import type { VideoPlayerProps } from 'payload-video-streaming/react'

const MyPlayer = ({ source, options, title }: VideoPlayerProps) => (
  <MediaPlayer src={source.hls} poster={source.poster} autoPlay={options.autoplay} title={title} />
)

<Video video={post.heroVideo} player={MyPlayer} />
<VideoBlock block={block} player={MyPlayer} />
videoJSXConverters({ player: MyPlayer })
```

`source.hls` works with hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer and AVPlayer. `source.dash` (Cloudflare only) works with Shaka Player and dash.js.

[`examples/players`](./examples/players) has ready-made players: [hls.js](./examples/players/HlsJsPlayer.tsx), [Bunny's player controlled with player.js](./examples/players/BunnyPlayer.tsx), and snippets for Video.js, Vidstack, Shaka, dash.js, Mux Player and mobile apps.

Some videos have to be resolved in the browser: unpopulated relationships, and private videos the server couldn't sign. `Video` and the `useVideoSource(video)` hook fetch these with the visitor's session. If you render from a Server Component and this can happen, make your player a Client Component. `getVideoSource(video)` returns the same `source` object for your own markup.

### Signed (private) videos

Turn on `signedPlayback` for a video (or `upload.signedPlayback` for every new one). Then:
- **With a signing key**, every read includes freshly signed URLs, for readers that pass `access.playback`. That means `signingKey` on Cloudflare and Mux, and the token keys on Bunny.
- **Without one**, reads return `urls: null`. `Video` then calls the playback endpoint. That endpoint can only sign through Cloudflare's rate-limited `/token` API; Mux and Bunny have no such API, so configure their keys.

```ts
const res = await fetch(`/api/videos/${id}/playback?expiresIn=600`, { credentials: 'include' })
const { urls, expiresAt } = await res.json()
```

Tokens are signed to outlast the video, so they never expire mid-playback. By default a token lasts `max(playback.expiresIn, duration × 2 + 10 minutes)`, capped at the provider's maximum. Don't cache pages that embed signed URLs for longer than `playback.expiresIn`.

How private videos differ by provider:
- **Bunny:** signing is a library setting, so the admin shows `signedPlayback` read-only.
- **Mux:** switching a video between public and signed replaces its playback ID, so old public URLs stop working.
- **Downloads of signed videos:** the token must allow them. That happens automatically once an MP4 download is ready, or pass `?downloadable=true`.

## Uploading

Every upload goes straight from the browser to the provider. In the admin:
- **Videos list:** drop one file to upload it and open it, or several to upload them as separate videos, 3 at a time, each with progress, pause, cancel and retry.
- **Any `videoField()`** (and the video block) has "Upload new video" next to the picker. The new video is selected when its upload finishes. Turn it off with `videoField({ name, upload: false })`.
- **Import from URL:** the provider fetches the file.

**On your site,** let members upload their own videos with `ownership`, `moderation`, upload limits and the `VideoUploader` form. See [Member uploads](./docs/member-uploads.md).

**When a video is ready** (or fails), `hooks.onReady`, `hooks.onError` and `hooks.afterStatusChange` run, whatever changed its status:

```ts
videoPlugin({
  providers,
  hooks: {
    onReady: async ({ doc, req }) => req.payload.logger.info(`${doc.title} is ready`),
  },
})
```

**Building your own upload UI:** see [Uploading from your own frontend](./docs/api.md#uploading-from-your-own-frontend).

## Keeping status in sync

Providers encode videos asynchronously, so each document needs to hear when its video becomes `ready` (or fails). Use whichever mechanisms fit your deployment. **Uploads and playback work without any of them.**

| Mechanism | When it runs | Setup |
| --- | --- | --- |
| Admin polling | While an editor has the video open | None |
| Webhook | The moment the provider finishes | `npx payload-video-streaming webhooks --url https://your-site.com` prints each provider's URL and steps (see [Webhooks](./docs/webhooks.md)) |
| Sync-pending job | On your cron | `syncPendingTask: { cron: '*/5 * * * *' }` (or `VIDEO_SYNC_CRON`) |
| `POST /api/videos/sync-pending` | Whenever you call it | Any external cron, authenticated as a user with `update` access (e.g. an API key). `?limit=` up to 500 |
| `getVideo(payload).syncPending()` | From your own code | None |

The sync-pending job checks only documents that aren't `ready` or `error` yet, oldest first. If an asset has disappeared at its provider (for example, an upload URL that expired unused), its document is marked `error` with code `notFound`.

```ts
// Webhook-free: settle processing videos every minute
videoPlugin({ providers, syncPendingTask: { cron: '* * * * *' } })

// You already run Payload jobs elsewhere (worker, /api/payload-jobs/run): only schedule it
videoPlugin({ providers, syncPendingTask: { autoRun: false, cron: '*/5 * * * *', queue: 'default' } })
```

`cron` adds the task's schedule and a `jobs.autoRun` entry for its queue, alongside any `autoRun` you already have. That suits long-running servers. Payload starts its crons with the first admin or API request, so standalone scripts need `getPayload({ config, cron: true })`. On serverless hosts, call the endpoint from a scheduled function instead.

Statuses are the same on every provider: `waiting`, `queued`, `processing` (with `progress` when the provider reports it), `ready` and `error`. The [API reference](./docs/api.md#statuses) maps them to each provider's states.

## Examples

[`examples/`](./examples) has copy-pasteable, type-checked setups:
- **Configs:** a basic config, and configs for [Mux](./examples/mux/payload.config.ts) and [Bunny Stream](./examples/bunny/payload.config.ts).
- **Content:** private members-only videos, and video blocks in layouts and rich text.
- **Frontend:** Next.js pages, including [members uploading their own videos](./examples/frontend/member-upload/page.tsx), [Bunny's player controlled from the page](./examples/frontend/bunny-player/page.tsx), and bring-your-own players.
- **Uploads and sync:** webhook-free sync, and custom upload UIs (React and framework-free).
- **Server and tests:** server scripts, and testing your app against the built-in fake provider.

Beyond this README:
- [Configuration reference](./docs/configuration.md): every option and environment variable.
- [API reference](./docs/api.md): REST endpoints, uploads from your own frontend, the server API (`getVideo(payload)`), and writing a provider.

## Local development

You don't need containers or a provider account:

```bash
bun install          # installs only; everything else runs on Node
npm run dev          # http://payload-video-streaming.localhost/admin (auto-login dev@payloadcms.com / test)
npm run dev:direct   # the same without portless: http://localhost:3000/admin
```

The dev app runs on a SQLite file. `VIDEO_PROVIDER` picks the provider: `cloudflare` (the default), `mux` or `bunny`. Without credentials for it in `.env` (see [`.env.example`](./.env.example)), or with `VIDEO_FAKE=1`, it also starts the **fake provider**: an in-memory emulator of the provider's API, uploads and delivery.

- **Named URLs:** `npm run dev` goes through [portless](https://github.com/vercel-labs/portless), which gives the app a stable named URL instead of a port and gives the fake its own (`fake.payload-video-streaming.localhost`).
- **Certificates:** portless serves HTTPS and asks for `sudo` once to trust its certificate authority. For plain HTTP without `sudo`, run `npx portless proxy start --unprivileged` first.
- **Without portless:** `PORTLESS=0 npm run dev` skips it.

Use the fake in your own app or tests:

```ts
import { cloudflareStream } from 'payload-video-streaming/cloudflare'
import { startFakeCloudflareStream } from 'payload-video-streaming/testing'

const fake = await startFakeCloudflareStream()
videoPlugin({ providers: [cloudflareStream(fake.providerOptions)] })
// fake.setStatus(assetId, 'ready'), fake.buildWebhook(assetId, secret), fake.requests, await fake.stop()
```

Every fake has the same shape. `startFake('cloudflare' | 'mux' | 'bunny')` picks one, and `npx payload-video-streaming-fake --provider mux` runs one on its own.

### Testing

```bash
npm run test:unit                    # pure modules
npm run test:int                     # real Payload + a fake provider; TEST_DB=sqlite|mongodb|postgres, TEST_PROVIDER=cloudflare|mux|bunny
npm run test:e2e                     # Playwright, admin UI and frontend against the fake; VIDEO_PROVIDER=cloudflare|mux|bunny
npm run test:live                    # real provider APIs, each only when its credentials are in .env
npm run test:payload3                # everything against Payload 3
```

MongoDB and Postgres run as local processes, so no Docker is needed. [TESTING.md](./TESTING.md) has the full report.

## Notes

- **Playability:** a video plays only once `readyToStream` is `true`. Encoding usually takes seconds to a few minutes; on Bunny's standard tier it can take much longer (see [Bunny Stream](#bunny-stream)).
- **Edits in Payload reach the provider.** Changing `signedPlayback`, `allowedOrigins`, the poster time, the title or `meta` updates the provider, and deleting a document deletes its asset (`deleteFromProvider`).
- **Databases and transactions:** the plugin works with the SQLite, Postgres and MongoDB adapters, using portable field types only. Its writes pass `req`, so they join your transaction.
- **Replacing a video** keeps the original until the replacement is ready, so a cancelled upload never loses it. Replacements stay on the same provider, and moving videos between providers isn't supported.
- **Cloudflare:**
  - It allows **one webhook URL per account**. Environments that share an account should rely on the sync-pending job.
  - Its `/token` API is rate-limited, so configure a `signingKey` for production traffic.
  - `maxDurationSeconds` reserves storage minutes until an upload completes.
- **Mux:**
  - It fetches caption files from your server, which the plugin serves at a signed, one-hour URL. Mux must be able to reach that URL, so caption uploads don't work from localhost.
  - A video's `assetId` stays empty until its upload finishes.
- **Bunny** has no file-replace API. "Replace video" creates a new Bunny video and deletes the old one once the new one is ready.
- **Compared with [`payload-video-stream`](https://www.npmjs.com/package/payload-video-stream):** that is a separate, Cloudflare-only plugin built on Payload upload collections. This one supports Payload 4 as well as 3 and several providers. It uploads straight from the browser to the provider, and includes a video block and frontend components.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup and guidelines, and [ROADMAP.md](./ROADMAP.md) for planned features. Report security problems privately, as described in [SECURITY.md](./SECURITY.md).

## License

[MIT](./LICENSE)
