# API reference

The REST endpoints, uploading from your own frontend, the server-side API and the video statuses. For rendering videos in React, see the [README](./rendering.md).

- [Statuses](#statuses)
- [REST endpoints](#rest-endpoints)
- [Uploading from your own frontend](#uploading-from-your-own-frontend)
- [Access helpers](#access-helpers)
- [Server API](#server-api)
- [Frontend exports](#frontend-exports)
- [Writing a provider](#writing-a-provider)

## Statuses

Every provider's states map to five neutral statuses:

| Status | Meaning | Cloudflare | Mux | Bunny (API status) |
| --- | --- | --- | --- | --- |
| `waiting` | Waiting for the upload | `pendingupload` | upload `waiting` | 0 Created |
| `queued` | Received or being fetched, waiting to be processed | `queued`, `downloading` | asset `preparing` before transcoding | 1 Uploaded |
| `processing` | Encoding; `progress` holds a percentage when the provider reports one | `inprogress`, `live-inprogress` | asset `preparing` (transcoding) | 2 Processing, 3 Transcoding, 7/8 JIT |
| `ready` | Playable | `ready` | asset `ready` | 4 Finished |
| `error` | Processing failed (see the document's `error`) | `error` | asset `errored`; upload `errored`, `timed_out` or `cancelled` | 5 Error, 6 Upload failed |

Bunny's webhooks use different numbers for the same states; the plugin treats every Bunny webhook as "fetch the current state", so retries and out-of-order deliveries can't move a document backwards.

## REST endpoints

All paths are under `/api/<collectionSlug>` (default `/api/videos`). Collection access control always applies, plus the plugin's `access.*` hooks. A feature the document's provider doesn't support answers **501** with a clear message.

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/upload` | `{ size, filename?, title?, id?, provider?, type?, watermark? }` → `{ id, provider, assetId?, upload }`. Signing follows the provider's `signedPlayback` setting. Creates or replaces the document; `upload` says where and how the browser sends the file (see below) |
| `POST` | `/import` | `{ url, title?, provider?, watermark? }` → `{ doc }`: the provider fetches the video from the URL. `watermark` (here and in `/upload`): a watermark id, or `null` for none; omitted, the default. See [Watermarks](./watermarks.md) |
| `GET` | `/watermarks/options` | With `watermarks`: `{ watermarks: [{ id, name }], default }`, the watermarks the caller may choose. Needs `create` or `update` access |
| `POST` | `/webhook/:provider` | Webhook receiver for that provider (signature-verified, no session needed). 404 when the provider has no webhook secret configured. See [Webhooks](./webhooks.md) |
| `GET` | `/webhooks/status` | Per provider: whether webhooks are configured, the URL to register, setup steps, and the last delivery and rejection. Needs unrestricted `update` access |
| `GET` | `/:id/playback` | Playback URLs, with a signed token when needed. Query: `expiresIn`, `downloadable` |
| `GET` | `/:id/poster-choices` | The generated thumbnails editors can choose as the poster (Bunny) |
| `GET` | `/storyboard/:id.vtt` | A generated storyboard (Cloudflare, Bunny). Signed URL from `playback.urls.storyboard`; no session needed |
| `GET` | `/:id/stats` | Viewing stats. Query: `range` or `from`/`to`, `granularity`, `refresh`. See [Viewing stats](./stats.md) |
| `GET` | `/stats/library` | A provider's library-wide viewing stats (`?provider=`) |
| `POST` | `/:id/sync` | Re-fetch status from the provider |
| `POST` | `/sync-pending` | Refresh every document that's still processing (needs collection `update` access). Query: `limit` |
| `GET` | `/:id/captions` | List captions |
| `PUT` | `/:id/captions/:language` | Upload a WebVTT file (multipart `file`, or a raw `text/vtt` body) |
| `POST` | `/:id/captions/:language/generate` | Generate captions with AI |
| `DELETE` | `/:id/captions/:language` | Delete a caption track |
| `GET` | `/:id/audio-tracks` | List extra audio tracks (read access) |
| `POST` | `/:id/audio-tracks` | `{ label, language?, url? \| source? }` → `{ audioTrack, audioTracks }`: the provider downloads the file from `url`, or from a `source` file (id) of `audioTracks.sourceCollection`. See [Audio tracks](./audio-tracks.md) |
| `PATCH` | `/:id/audio-tracks/:trackId` | `{ label?, default?: true }`: rename, or make it the default, where the provider allows |
| `DELETE` | `/:id/audio-tracks/:trackId` | Delete an audio track |
| `GET`/`POST` | `/:id/downloads` | Read or create downloads (`{ type: 'default' \| 'audio' }`) |
| `DELETE` | `/:id/downloads/:type` | Remove a download |
| any | `/providers/:provider/…` | Extra endpoints a provider contributes, if any. They need `update` access to the videos collection unless the provider sets `access: 'read'` or `'public'` |

Documents in responses (`/import`, `/:id/sync`) are read with the caller's access, so field-level `access.read` applies. A caller who can't read the document gets its `id` and `status` only.

Provider API failures return `502` (or the provider's `404`/`429`) with `{ errors, provider, providerErrors }`.

## Uploading from your own frontend

`upload` is one of three protocols, chosen by the provider:

| `upload.protocol` | Fields | What to do |
| --- | --- | --- |
| `post` | `url`, `fieldName?`, `fileName?` | One multipart POST of the file (field `fieldName`, default `file`; named `fileName` when set). Cloudflare, files ≤ `directUploadMaxBytes` |
| `tus` | `uploadUrl?` or `endpoint?`, `headers?`, `metadata?`, `chunkSize?` | Resumable tus upload. Cloudflare, larger files (an existing upload at `uploadUrl`); Bunny, every upload (`endpoint` plus the signed `headers` and `metadata`) |
| `put-chunked` | `url`, `chunkSize`, `headers?` | Sequential PUTs with `Content-Range` headers (`ChunkedUpload` does this). Mux |

Pass the file's MIME `type` too when `upload.allowedTypes` is set. Upload rules answer `413` (too large), `415` (file type) or `400` (`upload.validate`).

`payload-video-streaming/react` has everything for this, with no admin or Payload imports:

| Export | What it does |
| --- | --- |
| `VideoUploader` | A ready-made, unstyled upload form that follows the video until it's ready (see [Member uploads](./member-uploads.md)) |
| `useVideoStatus(id, { sync? })` | Polls a video until it's `ready` or `error` |
| `useVideoUpload(api)` | One upload as React state, with pause, resume and cancel |
| `useUploadQueue(api, { concurrency })` | Several files at once, each its own video, with per-file pause, cancel and retry |
| `uploadVideoFile(api, file, options, callbacks)` | The engine underneath, without React: returns `{ done, pause, resume, cancel }` |
| `createPluginApi(apiRoute, collectionSlug)` | The REST client they take (uses the browser's session cookie) |

```tsx
import { createPluginApi, useVideoUpload } from 'payload-video-streaming/react'

const api = createPluginApi('/api', 'videos')
const { start, pause, resume, cancel, state } = useVideoUpload(api)
await start(file, { title: 'My video' })
```

[`examples/custom-upload/vanilla-upload.ts`](../examples/custom-upload/vanilla-upload.ts) handles the protocols by hand, without the package's client code. A webhook, the sync-pending job or `POST /:id/sync` then moves the document to `ready`.

The admin components are exported from `payload-video-streaming/client`:

- **Uploading:** `Uploader`, `BulkUploader`, `ListUploader` and `VideoRelationshipField` (the `videoField()` input).
- **The video panel:** `VideoField`, `CaptionsManager`, `DownloadsPanel`, `PosterPicker`, and `AudioTracksField` (the "Audio tracks" field, wrapping `AudioTracksPanel`).
- **List cells and labels:** `ThumbnailCell`, `DurationCell` and `VideoBlockLabel`.
- **Webhooks:** `WebhookStatusPanel`.
- **Lower level:** `ChunkedUpload` and the `VideoApiError` class.

Their text is translated with Payload's `useTranslation`, under the `payload-video-streaming` namespace. Outside the admin (without Payload's translation context) they show English. The English strings are exported from the package root as `translations`, with the `VideoTranslations` and `VideoTranslationKey` types. See [Translations](./i18n.md).

### Admin styling

The admin components use Payload's own `Button`, `Pill`, `CopyToClipboard` and `ShimmerEffect`, so they look like the rest of the admin.

Everything else is styled by one stylesheet, `styles.css`, which ships with the components:

- **Class names:** all start with `pvs-`.
- **Colors and radii:** they come from the admin's design tokens. Payload 4's `--color-*` and `--radius-*` come first, then Payload 3's `--theme-*` and `--style-radius-*`. So light, dark and high-contrast themes apply on both versions.
- **Plugin variables:** the tokens are mapped to `--pvs-*` variables (`--pvs-text`, `--pvs-bg-2`, `--pvs-border`, `--pvs-radius`…). Override them in your admin CSS to restyle the plugin.
- **Layout:** panels use container queries, so they adapt to the width they're placed in.

## Access helpers

These are exported from the package root, for the videos collection's `collection.access`. None is applied by default.

| Helper | Allows |
| --- | --- |
| `isVideoOwner({ field?, collection? })` | The signed-in user's own videos (needs `ownership`) |
| `isApprovedVideo({ field? })` | Approved videos (needs `moderation`) |
| `ownerOr(access, ownerOptions?)` | What `access` allows, plus the user's own videos |
| `approvedOrOwner({ or?, ownerCollection?, ownerField?, moderationField? })` | Approved videos for everyone, plus each user's own; `or` lets some users (e.g. moderators) see everything |
| `anyOf(...access)` | Combines access functions: `true` if one returns `true`, otherwise the `or` of their query constraints |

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
await videos.cleanupOrphans({ olderThanDays: 7 }) // provider videos no document references (dry run; dryRun: false deletes), see Orphan cleanup
await videos.applySigning()                     // after changing a provider's signedPlayback → { updated, failed }
await videos.webhookStatus(req, 'https://example.com') // per provider: URL to register, setup, last delivery/rejection
await videos.stats(id, { range: '30d' })       // viewing stats from the provider (cached), see Viewing stats
await videos.libraryStats({ provider: 'mux', range: '7d' })
await videos.getPlayback(doc, { expiresIn: 600 })
await videos.addAudioTrack(doc, { label: 'Español', language: 'es', url }, req) // see Audio tracks
await videos.getPlayback(doc, { providerOptions: { accessRules: [{ type: 'ip.geoip.country', action: 'allow', country: ['US'] }] } })
videos.provider()                               // the default provider; videos.provider('cloudflare') by id
videos.providers.all                            // every configured provider
```

Inside hooks and endpoints, pass `req` (for example `videos.sync(id, req)`) so writes join the current transaction.

The Cloudflare provider has its own helpers: `videos.provider<CloudflareStreamProvider>('cloudflare').client` is the typed Stream REST client, and `.signToken(uid, opts)` signs a token. Framework-agnostic helpers with no Payload dependency, such as `StreamClient`, URL builders, `signStreamToken` and `verifyWebhookSignature`, are exported from `payload-video-streaming/cloudflare`.

## Frontend exports

`payload-video-streaming/react`:

- **Components:** `Video`, `VideoBlock`, `ClientVideo`, `VideoIframe`, `VideoFrame`, `VideoPlaceholder`.
- **Rich text:** `videoJSXConverters`.
- **Sources:** `useVideoSource`, `getVideoSource`, `isVideoSourceExpired`.
- **Seek previews:** `useStoryboard`, `parseStoryboardVtt`, `storyboardCueAt`, and the `StoryboardCue` type.
- **Uploads:** `VideoUploader`, `useVideoStatus`, `useVideoUpload`, `useUploadQueue`, `uploadVideoFile`, `createPluginApi` (see [above](#uploading-from-your-own-frontend)).
- **Helpers:** `videoIframeSrc`, `videoAspectRatio`, `videoDocId`, `blockPlayerOptions`.
- **Types:** `VideoSource`, `VideoPlayerOptions`, `VideoPlayerProps`, `VideoPlayerComponent`.

Each provider's iframe takes player options in its own format. The mapping is a plain table, `IFRAME_PARAMS`, keyed by provider id.

## Writing a provider

Providers implement the `VideoProvider` interface exported from the package root. It covers:

- uploads, asset reads and updates, and playback URLs;
- optional captions, audio tracks (`capabilities.audioTracks` with `audioTracks.add/list/remove`, and `update` when tracks can be renamed or made the default), downloads and webhooks. `webhookSetup` explains webhook setup to the CLI, the admin and error messages.
- posters and seek previews:
  - `capabilities.posterFrame`: `time`, or `choices` with `posterChoices()`;
  - `capabilities.animatedPoster`: `clip` or `preview`;
  - `capabilities.storyboard`: `native`, or `generated` with `frameUrl()` (one frame per cue) or `storyboardVtt()` (the provider writes the track, e.g. over sprite sheets);
  - `playback()` receives the editor's poster in `asset.poster`.
- watermarks: `capabilities.watermarks` (`overlay`, or `profiles` with `watermarks.createProfile()` and `deleteProfile()`); uploads get `watermark` in their settings. See [Watermarks](./watermarks.md#custom-providers).

Providers can add endpoints (`endpoints`), mounted under `/providers/:provider/…`. Each one's `access` says who may call it: `update` (the default) for callers who may update videos, `read` for those who may read them, or `public` for anyone, e.g. a callback from the provider, which then has to authenticate the request itself.

A `capabilities` object tells the core which admin panels and endpoints to show. Cloudflare's implementation (`src/providers/cloudflare/provider.ts`) is the reference.
