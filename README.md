<!-- rumdl-disable MD033 MD041 -->
<div align="center">
  <h1>payload-video-streaming</h1>
  <p><strong>Video for Payload CMS, from upload to playback.</strong></p>
  <p>Upload straight to Cloudflare Stream, Mux or Bunny Stream, follow encoding in the admin,<br>and play videos on your site with any player. One plugin for Payload 3 and 4.</p>

  <a href="https://www.npmjs.com/package/payload-video-streaming"><img src="https://img.shields.io/npm/v/payload-video-streaming.svg" alt="npm"></a>
  <a href="https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml"><img src="https://github.com/BarakChamo/payload-video-streaming/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Payload-3%20%7C%204-black" alt="Payload 3 and 4">

  <p>
    <a href="#quick-start">Quick start</a> &bull;
    <a href="#providers">Providers</a> &bull;
    <a href="#features">Features</a> &bull;
    <a href="#documentation">Docs</a> &bull;
    <a href="./examples">Examples</a> &bull;
    <a href="./CHANGELOG.md">Changelog</a>
  </p>
</div>
<!-- rumdl-enable MD033 MD041 -->

## Why payload-video-streaming

- **One `videos` collection, any provider.** Cloudflare Stream, Mux and Bunny Stream behind the same fields, admin and API. Configure one or several.
- **Uploads skip your server.** Files go from the browser straight to the provider, large ones resume after interruptions, and editors can upload many at once.
- **A real admin for video.** Upload, processing status, preview, replace, import from URL, a poster picker (any frame, an animated clip or an image), captions (uploaded or AI), extra audio tracks (dubs and other languages) and downloads. It's built from Payload's own components and design tokens, so it fits the admin in light and dark themes on Payload 3 and 4. Editors can also upload straight from any video field.
- **Play it anywhere.** React components for video fields, blocks and rich text, with the provider's player or yours (hls.js, Video.js, Vidstack, Mux Player…).
- **Public or private.** Visitors watch the videos your pages embed. Signed playback and access hooks decide who sees private ones.
- **Member uploads.** Let your site's users upload, with ownership, review before publishing, limits and a drop-in form.
- **Light.** Providers are called over REST with `fetch`: no SDKs at runtime. A built-in fake provider lets you build and test without an account.

> **Coming from `payload-cf-stream`?** This is its successor. See [Migrating from payload-cf-stream](./docs/migrating-from-payload-cf-stream.md).

## Quick start

You need Payload `^3.94.0` or `^4.0.0-beta.12` and an account with one of the providers.

### 1. Install

```bash
npm install payload-video-streaming
```

### 2. Add the plugin and a provider

This uses Cloudflare Stream; [Mux and Bunny](#providers) work the same way.

```ts
// payload.config.ts
import { buildConfig } from 'payload'
import { videoField, videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'

export default buildConfig({
  collections: [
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

Prefer environment variables? `videoPlugin(videoOptionsFromEnv())` configures every provider it finds ([variables](./docs/configuration.md#environment-variables)).

### 3. Regenerate the admin import map

So Payload finds the plugin's components:

```bash
npx payload generate:importmap
```

Upload a video under **Videos** in the admin. It updates on its own while the provider processes it.

### 4. Render it on your site

```tsx
import { Video } from 'payload-video-streaming/react'

const post = await payload.findByID({ collection: 'posts', id, depth: 1 })

<Video video={post.heroVideo} />   // the provider's player, or pass player={YourPlayer}
```

Anyone who can read the post can watch its video, even though the videos collection itself is only readable by logged-in users by default ([who can watch](./docs/rendering.md#who-can-watch)).

## Providers

| Provider | Setup | Import |
| --- | --- | --- |
| **Cloudflare Stream** | Account ID and an API token with **Stream · Edit** ([guide](./docs/providers/cloudflare.md)) | `cloudflareStream()` from `payload-video-streaming/cloudflare` |
| **Mux** | An access token with **Mux Video: Read and Write** ([guide](./docs/providers/mux.md)) | `muxVideo()` from `payload-video-streaming/mux` |
| **Bunny Stream** | Library ID, API key and CDN hostname ([guide](./docs/providers/bunny.md)) | `bunnyStream()` from `payload-video-streaming/bunny` |

```ts
muxVideo({ tokenId: process.env.MUX_TOKEN_ID!, tokenSecret: process.env.MUX_TOKEN_SECRET! })

bunnyStream({
  libraryId: process.env.BUNNY_STREAM_LIBRARY_ID!,
  apiKey: process.env.BUNNY_STREAM_API_KEY!,
  cdnHostname: process.env.BUNNY_STREAM_CDN_HOSTNAME!,
})
```

Each guide covers signing keys, webhooks, limits and what was verified against a real account.

### What each provider supports

The admin shows only what a video's provider can do, and endpoints for anything else answer `501`.

| | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- |
| Browser upload | POST (≤200 MB) or tus | resumable chunked PUT | tus, signed by your server |
| Import by URL, server upload, adopt existing | ✓ | ✓ | ✓ |
| Encoding progress | ✓ | ✓ (while transcoding) | ✓ |
| Signed playback (optional, off by default; one setting per provider) | signing key optional | signing key required | match the library's token authentication |
| Per-video allowed origins | ✓ | — | — |
| Poster | any frame, GIF clip, image | any frame, WebP clip, image | 1 of 5 thumbnails, preview, image |
| Seek previews (storyboard) | ✓ (generated) | ✓ | ✓ (generated) |
| Captions | upload, AI (12 languages) | upload, AI (22 languages + auto) | upload, AI transcription |
| Extra audio tracks (from a URL) | ✓, rename, choose the default | ✓ (with a language), rename | — (from the source file only) |
| Downloads | MP4 and audio, per video | MP4 and audio, per video | MP4, library-wide |
| Watermarks ([`watermarks`](./docs/watermarks.md)) | profiles, per video | overlay, per video | library-wide, in Bunny's dashboard |
| HLS / DASH | ✓ / ✓ | ✓ / — | ✓ / — |
| Webhooks | ✓ | ✓ | ✓ |

All three are tested against real accounts, on Payload `4.0.0-beta.12` and `3.94.2`, with SQLite, Postgres and MongoDB ([TESTING.md](./TESTING.md)).

> [!IMPORTANT]
> **Bunny's standard encoding queue can be slow.** On a new library, videos waited at 0% for over 15 minutes; with Premium encoding they were ready in under a minute. [More on encoding and limits](./docs/providers/bunny.md#limits-and-behaviour-to-know).

## Features

### Uploading

Every upload goes straight from the browser to the provider.

- **Videos list:** drop one file to upload it and open it. Drop several and they upload as separate videos, 3 at a time, each with progress, pause, cancel and retry.
- **Any video field:** "Upload new video" next to the picker uploads and selects the new video without leaving the page.
- **Import from a URL:** the provider fetches the file.
- **Replace:** the original keeps playing until the replacement is ready.
- **Watermarks:** editors manage watermark profiles and choose one per upload, with a default in the options (Cloudflare, Mux; opt in with `watermarks`). See [Watermarks](./docs/watermarks.md).

Building your own upload UI? `useVideoUpload`, `useUploadQueue` and `uploadVideoFile` handle every provider's protocol ([API reference](./docs/api.md#uploading-from-your-own-frontend)).

### Videos in your content

`videoField()` adds a video to any collection, group or block. `videoBlock()` is a ready-made block for layout builders and Lexical rich text, with player settings editors can change.

```ts
fields: [
  videoField({ name: 'heroVideo' }),
  { name: 'layout', type: 'blocks', blocks: [videoBlock(), /* your blocks */] },
]
```

Populated videos carry a virtual `playback` field with their URLs in every REST, GraphQL and Local API read. → [Video fields and blocks](./docs/fields-and-blocks.md)

### Rendering and players

`payload-video-streaming/react` works in Server and Client Components, without importing Payload or Next.js.

```tsx
<Video video={post.heroVideo} />                         // a video field
<VideoBlock block={block} />                             // a video block
videoJSXConverters()                                     // video blocks in rich text
<Video video={post.heroVideo} player={HlsJsPlayer} />    // any player
```

- **Default player:** the provider's iframe player, which adds no JavaScript to the page.
- **Your own player:** any component that receives `{ source, options, title }`. `source.hls` works with hls.js, Video.js, Vidstack, native Safari and iOS, ExoPlayer and AVPlayer.

→ [Rendering videos](./docs/rendering.md), covering your own blocks, a page per video, client-only apps and caching. Ready-made players are in [examples/players](./examples/players).

### Posters and seek previews

- **Choosing a poster:** editors pick it in the video's **Poster** section. It can be:
  - **a frame:** scrub the video and use the frame (on Bunny, one of its 5 thumbnails);
  - **an animated clip:** a looping GIF or WebP;
  - **an image:** from your media collection, with `poster: { imageCollection: 'media' }`.
- **Where it shows:** every player shows the chosen poster, and `source.poster` gives it to yours.
- **Seek previews:** the thumbnails a player shows while scrubbing are published as a standard WebVTT thumbnails track (`source.storyboard`). Vidstack, Plyr, Video.js and Media Chrome take it directly, and `useStoryboard` helps players that don't.

→ [Posters](./docs/rendering.md#posters) and [seek previews](./docs/rendering.md#seek-previews-storyboards)

### Who can watch

- **Video documents** follow your collection access. By default, only logged-in users can read them.
- **Embedded videos** play for anyone who can read the page they're on. Signed videos, unapproved member uploads and anything `access.playback` denies are excluded.
- **Signed playback** is optional, off by default, and one setting per provider: every video a provider stores is signed or none is.
  - Turn it on with the provider's `signedPlayback` option (e.g. `cloudflareStream({ signedPlayback: true, … })`), or for every provider with `upload.signedPlayback`.
  - Readers who pass `access.playback` get tokens that outlast the video.
  - Mux needs a signing key. Bunny needs the library's token keys, with token authentication turned on in Bunny. Cloudflare works without a key, through its rate-limited token API.
  - To have both public and signed videos, configure the provider twice with different `id`s, one of them signed.

→ [Who can watch](./docs/rendering.md#who-can-watch) and [signed videos](./docs/rendering.md#signed-private-videos)

### Member uploads

Let your site's users upload their own videos:

- **`ownership`** records each video's uploader.
- **`moderation`** holds new uploads for review.
- **Upload rules** limit size and file type, and run your own checks (quotas, for example).
- **`<VideoUploader />`** is a drop-in upload form for your site.

```ts
import { ownerOr, videoPlugin } from 'payload-video-streaming'

const isAdmin = ({ req }) => req.user?.collection === 'users'

videoPlugin({
  providers,
  ownership: true,
  moderation: true,
  upload: { maxFileSize: 2 * 1024 ** 3, allowedTypes: ['video/*'] },
  collection: { access: { create: ({ req }) => Boolean(req.user), update: ownerOr(isAdmin), delete: ownerOr(isAdmin) } },
})
```

→ [Member uploads](./docs/member-uploads.md)

### Status updates and webhooks

Providers encode in the background. The plugin hears back in any of these ways:

| Mechanism | When | Setup |
| --- | --- | --- |
| Admin polling | While an editor has the video open | None |
| Webhook | The moment the provider finishes | `npx payload-video-streaming webhooks --url https://your-site.com` |
| Sync-pending job | On your schedule | `syncPendingTask: { cron: '*/5 * * * *' }` |
| `POST /api/videos/sync-pending` | From any external cron | An authenticated request |

The `webhooks` command prints each provider's URL and setup steps. It can also register Cloudflare's webhook for you (`--register cloudflare`) and test deployed endpoints (`--check`). The videos list shows whether each provider's webhook is working. → [Webhooks](./docs/webhooks.md)

### Lifecycle hooks

React when a video becomes ready or fails, whatever triggered the change:

```ts
videoPlugin({
  providers,
  hooks: {
    onReady: async ({ doc, req }) => { /* notify the uploader, publish the post… */ },
    onError: async ({ doc }) => { /* doc.error.code, doc.error.message */ },
  },
})
```

### Server API

```ts
import { getVideo } from 'payload-video-streaming'

const videos = getVideo(payload)
await videos.uploadFile({ file: buffer, filename: 'intro.mp4' })
await videos.importFromUrl({ url: 'https://example.com/video.mp4' })
await videos.getPlayback(doc, { expiresIn: 600 })
```

→ [API reference](./docs/api.md): REST endpoints, the server API, frontend exports and writing a provider.

### Orphan cleanup

Find provider videos no document references (a failed delete, `deleteFromProvider: false`, uploads made elsewhere) and delete them after a review:

```bash
npx payload-video-streaming orphans            # dry run: what would be deleted
npx payload-video-streaming orphans --delete
```

Videos from the last 7 days are skipped, and `orphans.creator` keeps other apps' videos in a shared account out. Also as `getVideo(payload).cleanupOrphans()` and an opt-in jobs task. → [Orphan cleanup](./docs/orphans.md)

## Documentation

| Guide | What's in it |
| --- | --- |
| [Configuration](./docs/configuration.md) | Every option and environment variable |
| [Video fields and blocks](./docs/fields-and-blocks.md) | `videoField()`, `videoBlock()` and the video document |
| [Rendering videos](./docs/rendering.md) | Components, players, your own blocks, who can watch, signed videos, caching |
| [Member uploads](./docs/member-uploads.md) | Ownership, moderation, upload rules, `VideoUploader` |
| [Webhooks](./docs/webhooks.md) | Setup per provider, the CLI, local tunnels, troubleshooting |
| [Audio tracks](./docs/audio-tracks.md) | Dubs and other languages: adding from a URL or an upload collection, defaults |
| [Viewing stats](./docs/stats.md) | Views, watch time, countries and retention from each provider |
| [Watermarks](./docs/watermarks.md) | Watermark profiles, choosing one per upload, provider support |
| [Orphan cleanup](./docs/orphans.md) | Finding and deleting provider videos no document references |
| [Translations](./docs/i18n.md) | The admin UI's strings: overriding them and adding languages |
| [API reference](./docs/api.md) | Statuses, REST endpoints, server API, frontend exports, writing a provider |
| Providers | [Cloudflare Stream](./docs/providers/cloudflare.md), [Mux](./docs/providers/mux.md), [Bunny Stream](./docs/providers/bunny.md) |
| [Examples](./examples) | Type-checked configs, Next.js pages, players, upload UIs, server scripts and tests |
| [Migrating from payload-cf-stream](./docs/migrating-from-payload-cf-stream.md) | Moving existing documents over |

### Entry points

| Import | For |
| --- | --- |
| `payload-video-streaming` | The plugin, `videoField()`, `videoBlock()`, access helpers, `getVideo()` |
| `payload-video-streaming/cloudflare`, `/mux`, `/bunny` | Provider factories, plus standalone REST clients, signing and webhook helpers |
| `payload-video-streaming/react` | `Video`, `VideoBlock`, `videoJSXConverters`, `VideoUploader`, upload and source hooks |
| `payload-video-streaming/client` | The admin components, if you build your own admin views |
| `payload-video-streaming/testing` | Fake providers for your own tests |
| `npx payload-video-streaming` | `webhooks`, `fake` and `migrate-cf-stream` commands |

## Good to know

- **Playback starts once the provider is done:** `readyToStream` turns `true`. That usually takes seconds to a few minutes.
- **Edits sync to the provider.** Changing allowed origins, the poster, the title or `meta` updates the provider. Signing follows the provider's `signedPlayback` setting: after changing it, existing videos update when they next sync, or all at once with `getVideo(payload).applySigning()`. Deleting a document deletes its video there too (`deleteFromProvider`).
- **Databases:** SQLite, Postgres and MongoDB work, and the plugin's writes join your transaction when you pass `req`.
- **One provider per video.** Replacements stay on the same provider; moving videos between providers isn't supported.
- **Provider quirks**, such as Cloudflare's single webhook URL, Mux's caption fetching and Bunny's replace behaviour, are listed in each [provider guide](#providers).

## Development

```bash
bun install    # installs only; everything else runs on Node
npm run dev    # the admin against a fake provider; no account, containers or database server needed
```

[CONTRIBUTING.md](./CONTRIBUTING.md) covers the dev app, the fake providers and the test suites. [ROADMAP.md](./ROADMAP.md) lists what's planned. Report security problems privately, as described in [SECURITY.md](./SECURITY.md).

## License

[MIT](./LICENSE)
