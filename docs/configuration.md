# Configuration reference

Everything `videoPlugin()` and the provider factories accept, and the environment variables `videoOptionsFromEnv()` reads. For a first setup, start with the [README](../README.md#quick-start).

- [Environment variables](#environment-variables)
- [`videoPlugin()`](#videoplugin)
- [`cloudflareStream()`](#cloudflarestream)
- [`muxVideo()`](#muxvideo)
- [`bunnyStream()`](#bunnystream)
- [Several providers](#several-providers)
- [Regions and data localization (Cloudflare)](#regions-and-data-localization-cloudflare)

## Environment variables

`videoOptionsFromEnv(overrides?, env?)` reads these and sets up every provider whose required variables are present. Anything passed in `overrides` wins; `overrides.cloudflare`, `overrides.mux` and `overrides.bunny` are merged into each provider's options, and `overrides.providers` replaces the detected providers.

**Core:**

| Variable | Option |
| --- | --- |
| `VIDEO_DEFAULT_PROVIDER` | `defaultProvider` |
| `VIDEO_SIGNED_PLAYBACK` (or `CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS`) | `upload.signedPlayback` (the default for every provider) |
| `CLOUDFLARE_STREAM_SIGNED_PLAYBACK`, `MUX_SIGNED_PLAYBACK`, `BUNNY_STREAM_SIGNED_PLAYBACK` | each provider's `signedPlayback` |
| `VIDEO_TOKEN_TTL_SECONDS` (or `CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS`) | `playback.expiresIn` |
| `VIDEO_SYNC_CRON` (or `CLOUDFLARE_STREAM_SYNC_CRON`) | `syncPendingTask.cron` (e.g. `*/5 * * * *`) |
| `VIDEO_STATS` | `false` turns viewing stats off |
| `VIDEO_STATS_CACHE_SECONDS` | `stats.cacheSeconds` |
| `VIDEO_STATS_DEFAULT_RANGE` | `stats.defaultRange` (`7d`, `30d`, `90d`) |
| `VIDEO_STATS_PROVIDERS` | `stats.providers` (comma-separated ids) |

**Cloudflare Stream** (configured when `CLOUDFLARE_ACCOUNT_ID` is set; `cloudflareOptionsFromEnv()` from `payload-video-streaming/cloudflare` reads the same variables):

| Variable | `cloudflareStream()` option |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | `accountId` (required) |
| `CLOUDFLARE_STREAM_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) | `apiToken` (required) |
| `CLOUDFLARE_STREAM_ANALYTICS_TOKEN` | `analyticsToken` |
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
| `MUX_DATA_ENV_KEY` | `data.envKey` (public Mux Data environment key, for `monitorMuxData`) |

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

## `videoPlugin()`

| Option | Default | Description |
| --- | --- | --- |
| `providers` | (required unless `disabled`) | The providers, e.g. `[cloudflareStream({ … })]`. Each needs a unique `id` |
| `defaultProvider` | the first provider | Provider for new uploads when several are configured |
| `collection.slug` | `videos` | Collection slug |
| `collection.adminGroup` | (none) | Admin sidebar group: a string, or labels per language (`{ en: 'Media', de: 'Medien' }`) |
| `collection.access` | Payload defaults (logged-in users) | Access functions for the videos collection, e.g. `{ read: () => true }` for public sites. See [Who can see videos](./rendering.md#who-can-watch) |
| `collection.override` | (none) | `(collection) => collection`: last chance to change the generated collection (access, fields, hooks…) |
| `access.upload` | collection `create` (or `update` when replacing) | Extra check for creating uploads and imports |
| `access.playback` | collection `read` | Extra check before handing out signed playback tokens |
| `access.manage` | collection `update` | Extra check for captions, audio tracks, downloads and sync |
| `access.stats` | collection `update` (library stats: unrestricted `update`) | Who may read viewing stats. See [Viewing stats](./stats.md) |
| `upload.signedPlayback` | `false` | Signed playback for providers that don't set their own `signedPlayback`. See [Signed videos](./rendering.md#signed-private-videos) |
| `upload.thumbnailTime` | (none) | Default poster frame, in seconds |
| `upload.creator` | uploading user's ID | `(req) => string` stored as the asset's `creator` |
| `upload.maxFileSize` | (no limit) | Largest file in bytes that `POST /upload` accepts (`413` otherwise) |
| `upload.allowedTypes` | (any) | MIME types (`video/mp4`), wildcards (`video/*`) or extensions (`.mkv`) that `POST /upload` accepts (`415` otherwise) |
| `upload.maxDurationSeconds` | (provider default) | Longest video for providers that enforce it at upload (Cloudflare). Requests can lower it, not raise it |
| `upload.validate` | (none) | `({ req, provider, size?, type?, filename?, url?, doc? }) => true \| string`: your own check before every `POST /upload` and `POST /import`, e.g. a quota. A string refuses the upload with that message (`400`) |
| `ownership` | `false` | `true` (or `{ field, relationTo, canAssign }`) adds an `owner` relationship set from the uploading user. Only `canAssign` users (default: nobody) and server code without a user change it. See [Member uploads](./member-uploads.md) |
| `moderation` | `false` | `true` (or `{ field, canModerate, defaultStatus }`) adds a `moderation` field (`pending`, `approved`, `rejected`). New videos are `approved` when the uploader can moderate (default: admin users), otherwise `pending`. Only moderators change it |
| `hooks.afterStatusChange` | (none) | `({ doc, previousDoc, previousStatus, status, req }) => void`, after every status change: webhook, sync, sync-pending or a new upload |
| `hooks.onReady` / `hooks.onError` | (none) | The same, only when a video becomes `ready` / `error`. Hook errors are logged, never thrown |
| `playback.expiresIn` | `3600` | Signed token lifetime in seconds (at most the providers' maximum; Cloudflare's is 86400) |
| `playback.coverDuration` | `{ factor: 2, marginSeconds: 600 }` | Extends tokens to `duration × factor + marginSeconds` so they outlast the video (still capped). `false` always uses `expiresIn` |
| `playback.populateOnRead` | `true` | Adds the virtual `playback` field on reads |
| `stats` | on | Viewing stats. `false` turns them off (no endpoints). See [Viewing stats](./stats.md) |
| `stats.cacheSeconds` | `900` | How long viewing stats are reused before asking the provider again. `0` turns caching off |
| `stats.admin` | on | The "Viewing stats" panel on each video: `{ sections, collapsed }`, or `false` for no panel. See [Viewing stats](./stats.md#in-the-admin) |
| `stats.defaultRange` | `30d` | Range used when a request names none (`7d`, `30d`, `90d`) |
| `stats.providers` | all | Only these providers (ids) serve stats |
| `audioTracks` | on | Extra audio tracks (dubs, other languages) on providers that have them. `false` turns them off (no endpoints, no panel). See [Audio tracks](./audio-tracks.md) |
| `audioTracks.sourceCollection` | (none) | An upload collection (e.g. `media`) editors can upload audio files to from the panel. The provider downloads each file from its URL, so it must be reachable from the internet. See [Audio tracks](./audio-tracks.md#from-an-upload-collection) |
| `audioTracks.sourceUrl` | the file's `url`, made absolute with `serverURL` | `({ doc, req }) => string \| undefined`: the URL the provider downloads a `sourceCollection` file from, e.g. a short-lived signed URL for private storage |
| `poster.imageCollection` | (none) | An upload collection (e.g. `media`) editors can pick poster images from. Without it, posters are frames or animated clips. See [Posters](./rendering.md#posters) |
| `playback.embeddedFields` | `[]` | More fields visitors get on embedded videos, besides those a player needs (`EMBEDDED_VIDEO_FIELDS`). See [Rendering videos](./rendering.md#who-can-watch) |
| `playback.embedded` | `true` | Visitors who can read a document can watch the videos it embeds (video fields, blocks, rich text), even without read access to the videos collection. Restricted videos are excluded: signed playback, unapproved ones with `moderation`, and those `access.playback` denies. See [Rendering videos](./rendering.md#who-can-watch) |
| `access.playback` (on reads) | | When it denies a reader, the virtual `playback` field has no URLs, signed or not |
| `watermarks` | `false` | `true` (or an object) adds watermark profiles: a `video-watermarks` collection and a "Watermark" choice when uploading, for Cloudflare and Mux. See [Watermarks](./watermarks.md) |
| `watermarks.default` | (none) | The `name` of the profile new videos get unless the upload chooses another one, or none (`watermark: null`) |
| `watermarks.imageCollection` | `poster.imageCollection` | An upload collection to pick watermark images from. Without it, editors enter an image URL |
| `watermarks.access` | manage: unrestricted videos `update`; read: videos `create` or `update` | Access control for the watermarks collection |
| `watermarks.slug` / `.adminGroup` / `.override` | `video-watermarks` / `collection.adminGroup` / (none) | Collection slug, admin group, and a last chance to change the collection |
| `videoBlock` | `false` | `true` (or `{ slug, defaults, fields, … }`) registers the video block in `config.blocks`, so fields and Lexical can reference it by slug |
| `syncPendingTask` | `false` | `true` registers the `videoSyncPending` Payload jobs task (queue or run it yourself) |
| `syncPendingTask.cron` | (none) | How often to sync pending videos, e.g. `'*/5 * * * *'` (5 fields, or 6 with seconds). Adds the schedule and a `jobs.autoRun` entry, so nothing else is needed |
| `syncPendingTask.queue` | `videos` | Jobs queue for the schedule and autoRun entry |
| `syncPendingTask.autoRun` | `true` with `cron` | Set `false` if you run jobs yourself (a worker or `/api/payload-jobs/run`) |
| `syncPendingTask.schedule` | (none) | Full Payload jobs `schedule` array; overrides `cron`/`queue` |
| `syncPendingTask.batchSize` / `.slug` | `50` / `videoSyncPending` | Documents per run / task slug |
| `deleteFromProvider` | `true` | Delete the provider asset when its document is deleted. When that fails, the next [orphan cleanup](./orphans.md) deletes it |
| `orphans.creator` | `upload.creator`'s value without a user, if constant; else every video | Orphan cleanup only considers provider videos with this creator, so other apps' videos in a shared account are never touched. `false`: every video. See [Orphan cleanup](./orphans.md#shared-accounts-the-creator-filter) |
| `orphans.olderThanDays` | `7` | Orphan cleanup skips videos newer than this, so uploads in progress are kept |
| `orphans.task` | `false` | `true` (or `{ cron, queue, schedule, autoRun, slug, dryRun }`, as for `syncPendingTask`) registers the `videoCleanupOrphans` jobs task. It only reports unless `dryRun: false`. See [Orphan cleanup](./orphans.md#on-a-schedule) |
| `disabled` | `false` | Keeps the schema but turns off endpoints, hooks and UI. `providers` may be empty |

The admin UI's text comes from Payload's `i18n.translations`, under the `payload-video-streaming` namespace. See [Translations](./i18n.md) to change strings or add languages.

## `cloudflareStream()`

| Option | Default | Description |
| --- | --- | --- |
| `accountId` | (required) | Cloudflare account ID |
| `apiToken` | (required) | API token with Stream:Edit |
| `analyticsToken` | `apiToken` | API token with Account Analytics:Read, for [viewing stats](./providers/cloudflare.md#viewing-stats). Set it when `apiToken` lacks that permission |
| `id` / `label` | `cloudflare` / `Cloudflare Stream` | Provider id stored on documents, and its admin label. Set `id` to configure two accounts |
| `customerCode` | auto | `customer-<code>.cloudflarestream.com` |
| `deliveryBaseUrl` | (none) | Base URL for playback URLs, e.g. a custom or regional hostname. Overrides `customerCode` |
| `apiBaseUrl` | `https://api.cloudflare.com/client/v4` | Override for API gateways or proxies (or the fake server) |
| `signedPlayback` | plugin's `upload.signedPlayback` (`false`) | Every video is signed (`requireSignedURLs`). Env `CLOUDFLARE_STREAM_SIGNED_PLAYBACK` |
| `signingKey` | (none) | `{ keyId, pem \| jwk }` for local token signing. Without it, tokens come from Cloudflare's rate-limited `/token` API |
| `webhook.secret` | (none) | Turns on `POST /api/videos/webhook/cloudflare` |
| `webhook.toleranceSeconds` | `300` | Maximum signature age |
| `upload.maxDurationSeconds` | `3600` | Cloudflare rejects longer videos (max 36000). Storage is reserved for this duration until the upload completes |
| `upload.directUploadMaxBytes` | 200 MB | Files above this use resumable tus uploads |
| `upload.tusChunkSize` | 50 MiB | Normalised to Cloudflare's rules (5–200 MiB, multiple of 256 KiB) |
| `upload.allowedOrigins` | `[]` | Hostnames allowed to embed new videos |
| `upload.expiryMinutes` | `360` | How long an upload URL stays valid |
| `upload.watermarkUID` | (none) | Watermark profile applied to new uploads that choose no watermark (see the plugin's [`watermarks`](./watermarks.md)) |
| `upload.scheduledDeletionDays` | (none) | Auto-delete new videos after N days (30 to 1096, Cloudflare's limits) |
| `playback.accessRules` | (none) | Default [access rules](https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/) embedded in tokens (at most 5) |
| `playback.iframe` / `playback.thumbnail` | (none) | Default iframe player and thumbnail options |
| `fetch` | global `fetch` | Custom fetch (tests) |

Cloudflare stores the poster position as a fraction of the duration. The plugin's `thumbnailTime` is in seconds, so a poster time chosen before the duration is known is applied as soon as the video is ready. Clearing the poster time sets it back to `0`, Cloudflare's default (the first frame).

## `muxVideo()`

| Option | Default | Description |
| --- | --- | --- |
| `tokenId` / `tokenSecret` | (required) | Access token with Mux Video read + write |
| `id` / `label` | `mux` / `Mux` | Provider id stored on documents, and its admin label. Set `id` to configure two environments |
| `signedPlayback` | plugin's `upload.signedPlayback` (`false`) | Every video is signed (playback policy `signed`). Needs `signingKey`. Env `MUX_SIGNED_PLAYBACK` |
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

## `bunnyStream()`

| Option | Default | Description |
| --- | --- | --- |
| `libraryId` / `apiKey` / `cdnHostname` | (required) | The video library, its API key and its CDN hostname (or a full base URL for a custom hostname) |
| `id` / `label` | `bunny` / `Bunny Stream` | Provider id stored on documents, and its admin label. Set `id` to configure two libraries |
| `signedPlayback` | on when a token key is set | Every video is signed; must match the library's token authentication. Env `BUNNY_STREAM_SIGNED_PLAYBACK` |
| `embedTokenKey` | (none) | Set when the library uses embed view token authentication: iframe URLs are signed |
| `cdnTokenKey` | (none) | Set when the pull zone uses CDN token authentication: HLS, images and MP4 URLs are signed (directory tokens, so segments inherit them) |
| `webhook.secret` / `.toleranceSeconds` | (none) / `21600` | The library's Read-Only API key; turns on `POST /api/videos/webhook/bunny`. Events older than the tolerance are ignored |
| `collectionId` | (none) | Put new videos in this Bunny collection |
| `upload.tusChunkSize` / `.tusSignatureTtlSeconds` | none / `86400` | tus chunk size; how long the browser's upload signature stays valid (min 3600) |
| `playback.iframe` | (none) | Default iframe options. `autoplay` is always sent, because Bunny's player autoplays otherwise |
| `playback.tokenCountries` | (none) | Lock signed CDN URLs to these countries |
| `playback.ignoreTokenParams` | `true` | Sign CDN URLs with `token_ignore_params=true`, so players may add their own query parameters (hls.js CMCD, analytics, cache busting). `false`: the CDN rejects any parameter that wasn't signed |
| `apiBaseUrl`, `embedBaseUrl`, `fetch` | Bunny's hosts, global `fetch` | Overrides for proxies and tests |

Signed playback is one setting per provider (`signedPlayback`), so the admin shows it read-only on every provider. On Bunny, MP4 downloads are a library setting too, and the poster time can only be set when the video is created.

## Several providers

```ts
videoPlugin({
  providers: [cloudflareStream({ … }), muxVideo({ … }), bunnyStream({ … })],
  defaultProvider: 'mux',
})
```

New uploads go to `defaultProvider`; with more than one provider the admin uploader shows a select. Existing documents keep playing from the provider that stores them, and a replacement upload stays on the same provider. Moving videos between providers isn't supported.

## Regions and data localization (Cloudflare)

Cloudflare Stream has **no per-video region or jurisdiction setting** in its API. Videos are stored and delivered from Cloudflare's global network. The provider exposes every endpoint it talks to, so it works with any regional or proxied setup:

- `apiBaseUrl`: route API calls through a gateway or proxy.
- `deliveryBaseUrl`: serve playback from a custom or regional hostname.

Account-level data localization (Cloudflare's [Customer Metadata Boundary](https://developers.cloudflare.com/data-localization/metadata-boundary/get-started/), EU/US) is configured in the Cloudflare dashboard, not through Stream. Cloudflare's [GraphQL datasets reference](https://developers.cloudflare.com/data-localization/metadata-boundary/graphql-datasets/) lists the Stream analytics datasets as **US only**. Check Cloudflare's current documentation for your compliance needs.
