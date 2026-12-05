# Changelog

## Unreleased

### Development

- [jscpd](https://github.com/kucherenko/jscpd) checks for duplicated code (part of `npm run check`), and `npm run check:dependencies` audits production dependencies with `bun audit`; the CI `quality` job runs both. `devEngines` asks for Node 24.22.3 or later for development.

## 0.6.1 (2026-12-05)

New development tooling and a codebase that passes it. The public API is unchanged, and the package is smaller (1.05 MB unpacked, from 1.18 MB).

### Development

- Tooling from the shared boilerplate: [oxfmt](https://oxc.rs/docs/guide/usage/formatter) formats the code (tabs, 100 columns, sorted imports), [oxlint](https://oxc.rs/docs/guide/usage/linter) replaces ESLint with every rule category as an error and type-aware rules, [knip](https://knip.dev) finds unused files, exports and dependencies, and [rumdl](https://github.com/rvben/rumdl) lints Markdown. `npm run check` runs them all with the typecheck and the unit and integration tests; CI runs them in a new `quality` job. The code was restructured to pass it (large modules split behind the same entry points); the public API is unchanged.

### Changed

- `VideoApiError` (from `createPluginApi`) has `name` `'VideoApiError'` instead of `'Error'`.
- Errors that aren't `Error` instances are shown with their text in the admin and in API messages, instead of `undefined` or `[object Object]`.
- The fake providers (`payload-video-streaming/testing`) are stricter with malformed requests: a JSON body that isn't an object is read as `{}`, fields of the wrong type are ignored, and status lookups no longer accept prototype keys such as `toString`. Requests from the plugin and the providers' documented shapes behave as before.

## 0.6.0 (2026-12-05)

Extra audio tracks, watermark profiles, orphan cleanup, and Mux Data in your own player.

**Upgrading with Postgres or SQLite:** the videos collection has a new `audioTracks` array (and, with `watermarks` on, a `watermark` field and the `video-watermarks` collection), so create and run a migration (`payload migrate:create`, then `payload migrate`). MongoDB needs nothing.

### Added

- **Extra audio tracks** ([#4](https://github.com/BarakChamo/payload-video-streaming/issues/4)): dubs, other languages and audio descriptions, on Cloudflare Stream and Mux. Each video's edit view has an "Audio tracks" panel to add a track from a URL (or, with `audioTracks.sourceCollection`, from a file uploaded to an upload collection), follow it to ready, rename it, choose the default (Cloudflare) and delete it. The provider downloads the file itself, so it never passes through Payload; `audioTracks.sourceUrl` returns a signed URL for private storage. REST: `GET`/`POST /:id/audio-tracks`, `PATCH`/`DELETE /:id/audio-tracks/:trackId`, with the same access as captions (`access.manage`); server API: `addAudioTrack()`, `syncAudioTracks()`, `updateAudioTrack()`, `deleteAudioTrack()`; `createPluginApi()` has the same. Tracks are part of the HLS stream, so players need no change. On by default; `audioTracks: false` turns it off. Bunny has no per-video audio API (its library setting plays the source file's audio streams). The fakes emulate both APIs. Custom providers implement `capabilities.audioTracks` and `audioTracks`. See [Audio tracks](./docs/audio-tracks.md).
- The videos collection has a new hidden `audioTracks` array (`trackId`, `label`, `language`, `isDefault`, `status`), mirrored from the provider. Projects with Postgres or SQLite migrations need a new migration.
- **Watermark profiles** ([#3](https://github.com/BarakChamo/payload-video-streaming/issues/3)). With `watermarks: true` (or `{ default, imageCollection, access, slug, adminGroup, override }`), editors manage watermarks in a `video-watermarks` collection (name, image from an upload collection or a URL, position, margin, size, opacity) and choose one in the uploader, for single and bulk uploads and replacements, with `watermarks.default` as the default. Each video records its watermark in a read-only `watermark` field, and the admin says it can't be changed after encoding. The server API (`createUpload`, `uploadFile`, `importFromUrl`) and `POST /upload` / `POST /import` take `watermark` (an id, or `null` for none); `GET /watermarks/options` lists the choices. Off by default; the videos collection's access is unchanged. See [Watermarks](./docs/watermarks.md).
  - **Cloudflare:** each watermark becomes a Cloudflare watermark profile when it's saved (created from the image URL), replaced when its settings change and deleted with it; new videos get `watermark.uid`. `upload.watermarkUID` still applies when an upload chooses none. `StreamClient` gains `createWatermark()`, `getWatermark()` and `deleteWatermark()`; the fake emulates `/stream/watermarks`.
  - **Mux:** the watermark is sent as an `overlay_settings` input with each new asset. The fake checks overlay inputs and records them (`FakeMux.overlays`).
  - **Bunny:** watermarks are a library-wide setting in Bunny's dashboard, so Bunny videos get no per-video choice.
  - Custom providers declare `capabilities.watermarks` (`'overlay'` or `'profiles'` with `watermarks.createProfile()` / `deleteProfile()`) and read `watermark` from the asset settings.
- **Orphan cleanup.** Finds provider videos that no document references (by asset id, `replacedAssetId` or, for Mux, a pending upload id) and deletes them after a review: `npx payload-video-streaming orphans` (a dry run; `--delete` deletes), `getVideo(payload).cleanupOrphans({ dryRun, olderThanDays, creator, provider })` (dry run unless `dryRun: false`), and an opt-in jobs task (`orphans.task`, report-only unless `dryRun: false`). Videos newer than `orphans.olderThanDays` (default 7) are skipped, and `orphans.creator` (default: a constant `upload.creator`) keeps other apps' videos in a shared account out. Works for Cloudflare Stream, Mux and Bunny Stream. See [Orphan cleanup](./docs/orphans.md).
- **Failed provider deletes are retried by the cleanup.** When deleting a document's provider video fails (or a replaced video's), the plugin records it in Payload's KV store instead of only logging it; the next cleanup deletes it whatever its age or creator, then forgets it.
- `NeutralAsset.uploadId`: the upload a Mux asset came from.
- **Mux Data in your own player.** `monitorMuxData(mux, video, source, { hls, Hls })` from `payload-video-streaming/react` starts `mux-embed` (which you install and pass in; the plugin doesn't depend on it) on a native or hls.js player and returns a function that stops it, so plays count in Mux Data and the plugin's viewing stats. `muxDataMetadata()` returns the metadata (Payload document id, title, duration, player name) for other Mux Data SDKs. The Mux provider's new `data.envKey` option (`MUX_DATA_ENV_KEY`) adds the public environment key to playback (`muxDataEnvKey`, also on `VideoSource`). Example: `examples/players/MuxDataHlsJsPlayer.tsx`. See [the Mux guide](./docs/providers/mux.md#your-own-player-with-mux-data).

### Changed

- The `migrate-cf-stream` and `orphans` commands share one Payload config loader (`--config`, `PAYLOAD_CONFIG_PATH` or Payload's usual locations).

## 0.5.0 (2026-12-05)

### Added

- **Viewing stats in the admin.** Each video's edit view has a "Viewing stats" panel below the poster section, with tables: totals, by day, by country and audience retention, for the last 7, 30 or 90 days, with what the provider's numbers mean. It loads when opened, refreshes on demand, and is shown to users with `access.stats`. Configure it with `stats.admin` (`sections`, `collapsed`, or `false`). `VideoStatsPanel` and `VideoStatsField` are exported from `payload-video-streaming/client`. See [Viewing stats](./docs/stats.md#in-the-admin).
- **Viewing stats** (server API and REST). `getVideo(payload).stats(id, { range })` and `GET /:id/stats` return a video's views, watch time, unique viewers, countries and retention from its provider, in one shape for every provider, with `definitions` saying what each provider's numbers mean. `libraryStats()` and `GET /stats/library` return library totals. Results are cached for `stats.cacheSeconds` (default 15 minutes). Access: `access.stats`, by default update access to the video. Configurable with `stats` (`false` to turn off, `cacheSeconds`, `defaultRange`, `providers`) or the `VIDEO_STATS*` environment variables; in the browser, `createPluginApi().stats()` and `.libraryStats()`. Custom providers implement `capabilities.stats` and `stats.video()`. See [Viewing stats](./docs/stats.md).
- **Cloudflare: viewing stats** from the GraphQL Analytics API: minutes delivered by Cloudflare's CDN (sampled) and countries, by day or hour, per video and library-wide, up to 91 days back (ranges over 32 days are split into several queries in one request). Needs a token with Account Analytics: Read: the `apiToken`, or a separate `analyticsToken` (`CLOUDFLARE_STREAM_ANALYTICS_TOKEN`). The fake answers `POST /client/v4/graphql` (`addMinutesViewed()`, `denyAnalytics`). See [Viewing stats](./docs/providers/cloudflare.md#viewing-stats).
- **Mux:** viewing stats from Mux Data: views, playing time, unique viewers, countries and retention (the engagement heatmap, beta), by day or hour, 100 days back, for a video or the library. Needs an access token with **Mux Data** read access (a new token: permissions can't be added to an existing one) and a Mux Data SDK in the player (built into Mux Player; `mux-embed` for hls.js). The fake Mux serves the Data API (`FAKE_MUX_DATA`, `setDataAccess(false)`). See [the Mux guide](./docs/providers/mux.md#viewing-stats).
- **Bunny: viewing stats.** Views, watch time (seconds), countries and retention (Bunny's heatmap), by day or hour, one year back, per video and for the library, from Bunny's statistics API with the existing library API key. Only playback in Bunny's player is counted. `FakeBunnyStream` serves deterministic statistics and heatmaps. See [the Bunny guide](./docs/providers/bunny.md#viewing-stats).

### Fixed

- **Cloudflare:** browser uploads send the file named after the video's title (new optional `fileName` on `post` uploads), because Cloudflare renames videos after the uploaded file. The Cloudflare dashboard now shows the title, as it already did for server uploads.

### Docs

- The Cloudflare guide lists behaviour checked against a real account (tus `allowedorigins` and `maxDurationSeconds`, fractional thumbnail times, `meta` on pending uploads).
- The roadmap is up to date with 0.4.0.

### Testing

- The DNS-over-HTTPS fallback test no longer depends on the network's resolver.

## 0.4.0 (2026-12-04)

Fixes and follow-ups from a review against the Payload agent skill and the Mux, Bunny and Cloudflare docs.

### Security

- **Embedded videos:** visitors who can read a video only because a page embeds it get the fields a player needs (`EMBEDDED_VIDEO_FIELDS`), not internal ones like the owner, `meta`, `creator` or the provider's raw data. `playback.embeddedFields` adds more.
- **Endpoint responses** (`/import`, `/:id/sync`) are read with the caller's access, so field-level read access applies.
- **Provider endpoints** (`/providers/:provider/…`) need `update` access to the videos collection by default. A provider's endpoint can set `access: 'read'` or `'public'`.
- **Cloudflare: server uploads up to 200 MB are created with their settings.** `uploadFile()` creates a one-time direct upload with every setting (`requireSignedURLs`, `allowedOrigins`, `meta`, `creator`, `maxDurationSeconds`, `expiry`, `scheduledDeletion`, watermark), then sends the file to it. Before, the settings were applied by a second request, so a signed video was briefly public (and stayed public if that request failed). If the file upload fails, the pending video is deleted.

### Added

- **Admin UI translations.** Every label, description, button and notice the plugin adds to the admin uses Payload's i18n, under the `payload-video-streaming` namespace. The plugin ships English, exported as `translations` from the package root. Your config's `i18n.translations` win over the plugin's, so you can change single strings or add languages. See [Translations](./docs/i18n.md). The English text is unchanged. `collection.adminGroup` also takes labels per language (`{ en: 'Media', de: 'Medien' }`).
- **Bunny: seek previews.** `playback.urls.storyboard` is set for Bunny videos: a WebVTT thumbnails track the plugin writes over Bunny's seek sprites (`seek/_N.jpg`), served at a signed URL like Cloudflare's. The sprite layout was checked on a real library. Custom providers can write such a track with the new optional `storyboardVtt()` method (`storyboard: 'generated'` needs `frameUrl()` or `storyboardVtt()`).
- **Mux: clearing the poster time** clears it at Mux (`DELETE …/thumbnail-time`), so Mux goes back to its default frame. Before, Mux kept the old time and the next sync wrote it back. `AssetPatch.thumbnailTime` takes `null`; Cloudflare sets it back to `0` (the first frame).

### Changed

- **Bunny: players may add query parameters to signed URLs.** Signed CDN URLs include `token_ignore_params=true`, so hls.js with CMCD, analytics tags or cache busting no longer get 403s. `playback.ignoreTokenParams: false` restores strict signing. `signCdnUrl` signs a URL's own query parameters (directory tokens still reject them).
- **Mux: server uploads retry failed chunks** up to three times with exponential backoff on network errors, `429` and `5xx`. A chunk that still fails ends the upload with a `MuxError` naming the bytes.
- **Cloudflare: custom `meta` on tus uploads.** Browser and server tus uploads (over 200 MB) kept only `meta.name`; other keys are now set right after the upload is created.
- **Cloudflare: `StreamClient.uploadFile()`** takes `expiry` and `watermark` options. Without `maxDurationSeconds` it reserves Cloudflare's maximum (`UPLOAD_MAX_DURATION_SECONDS`, 10 hours) until the file arrives.
- **Admin:** `allowedOrigins` and `meta` moved from the sidebar into an "Embedding and metadata" section in the main column.

### Fixed

- **Webhooks:** a delivery that failed (e.g. a provider or database error) is no longer dropped as a duplicate when the provider retries it.
- **Deleted assets:** a video deleted at the provider (e.g. in its dashboard) is marked `error` (`notFound`) when its webhook arrives. Before, only unsettled videos were re-checked.
- **Lifecycle hooks:** edits made in `onReady`, `onError` or `afterStatusChange` (e.g. a title change) are pushed to the provider. Before, they inherited the plugin's internal "don't sync" flag.
- **`disabled: true`** keeps the `syncPendingTask` job registered (without schedule or autoRun), so disabling the plugin doesn't change the jobs collection's schema.
- **Poster images** resolve with the editor's own access to the image collection.
- **Mux:**
  - The poster time is only sent once the asset is ready, and kept below the duration. Before, Mux answered with a 400 and the save failed.
  - Assets on the deprecated `mp4_support` (e.g. adopted with `adoptExisting()`) show their MP4s from the asset's `static_renditions.status`, instead of "processing" forever, and `downloadMp4` points at the legacy file. Creating or removing a download on them fails with a `409` that explains how to switch the asset.
  - Generating captions again for a language replaces the earlier generated track (Mux needs unique track names).
  - Events that change nothing (`*.created`) no longer trigger an asset read.
  - Server uploads poll for the asset at most once a second.
- **Cloudflare:**
  - `upload.scheduledDeletionDays` must be 30 to 1096, Cloudflare's limits. Other values made every upload fail.
  - Imports send `input` instead of the deprecated `url`. `StreamClient.uploadFromUrl({ url })` still works.
  - The watermark (`upload.watermarkUID`) and `maxDurationSeconds` are applied to every server upload.
  - POSTs aren't retried on 5xx (other than 503), which could create duplicate videos.
  - Caption generation checks the language against the ones Cloudflare supports.
  - Signed tokens expire at most 24h minus a minute ahead, allowing for clock skew.
- **Bunny:**
  - Webhooks need the signature version and algorithm headers, as Bunny's docs require.
  - The MP4 fallback picks the single resolution of libraries that encode only above 1080p.

### Package

- The published package no longer includes source maps, which were over half its size and pointed at sources that aren't published. It's now about 0.94 MB unpacked.

### Testing

- **Mux fake:** `DELETE …/thumbnail-time`, `PUT …/mp4-support`, `setMp4Support()` and `failUploadRequests()`. `PATCH` `thumbnail_time` is refused unless the asset is ready and the time is below its duration, as at Mux.
- **Bunny fake:** serves seek sprites, and rejects unsigned query parameters unless the token ignores them.

## 0.3.0 (2026-12-04)

### Changed

- **Signed playback is one setting per provider**, the same for all three: `cloudflareStream({ signedPlayback })`, `muxVideo({ signedPlayback })` and `bunnyStream({ signedPlayback })`.
  - Environment variables: `CLOUDFLARE_STREAM_SIGNED_PLAYBACK`, `MUX_SIGNED_PLAYBACK` and `BUNNY_STREAM_SIGNED_PLAYBACK`.
  - Every video a provider stores is signed, or none is. Before, Cloudflare and Mux videos could be signed one by one.
  - The admin shows the video's `signedPlayback` read-only.
  - `POST /upload`, `POST /import` and the server API no longer take a per-video `signedPlayback`.
  - The plugin's `upload.signedPlayback` (`VIDEO_SIGNED_PLAYBACK`) stays as the default for providers that don't set their own.
  - Mux: `signedPlayback: true` needs a `signingKey` (startup fails without one).
  - Bunny: on by default when a token key is set, as before. It can now also be turned off explicitly.
- **Existing videos follow the setting.** A video whose signing differs from its provider's setting is updated when it next syncs. `getVideo(payload).applySigning()` updates them all at once. On Mux, switching replaces the playback ID, so old URLs stop working.
- **Public and signed videos side by side:** configure the provider twice, with different `id`s, one of them signed. The dev app does this (`cloudflare-private`, `mux-private`).

### Admin UI

- **Uses the admin's design tokens on Payload 3 and 4.**
  - Panels, notices, inputs, lists and progress bars take their colors, borders and radii from Payload 4's `--color-*` and `--radius-*` tokens, falling back to Payload 3's `--theme-*` and `--style-radius-*`.
  - Before, Payload 4 got hard-coded light colors, so buttons were unreadable in dark mode.
  - Styles now ship as a stylesheet (`styles.css`) instead of inline styles, so hover, focus and drag states work.
- **Payload's own components:**
  - `Button` for every action;
  - `Pill` for statuses;
  - `CopyToClipboard` for URLs (webhook URL, playback URLs);
  - `ShimmerEffect` while the player loads.
- **Responsive:**
  - Panels lay themselves out by the width they're given (container queries), from the main column to a phone.
  - Caption, download and upload rows stack on narrow widths.
  - The poster picker puts the saved poster above its controls.
- **Tidier:**
  - The video panel shows length, size and the provider ID as labeled facts.
  - Captions and downloads are separate sections.
  - Playback URLs come with copy buttons.
  - The poster section no longer nests a card in Payload's collapsible.
  - The poster type and Bunny's thumbnail number are set by the picker only, so their raw fields are hidden.
  - The list view's Duration column reads `1:05` instead of `65`.
- **Faster:**
  - Components that load the same video's playback URLs at once share one request.
  - Thumbnails load lazily, with fixed sizes.
  - Thumbnails are resized only where the provider supports it, and signed URLs are never changed: adding `height` to a signed Mux thumbnail broke it.
- **Accessibility:**
  - Real tabs for the poster modes.
  - Labeled progress bars and thumbnail choices.
  - Errors announced as alerts.
  - Keyboard focus outlines on dropzones, tabs and inputs.

### Features

- **Poster picker:** the video's new **Poster** section in the admin chooses what viewers see before playback. The choice applies on save, and the saved poster is shown alongside. See [Posters](./docs/rendering.md#posters). The options:
  - **A frame:** scrub a preview of the video and click "Use this frame". On Bunny, which can't move posters by time, choose one of its 5 generated thumbnails instead.
  - **An animated clip:** choose its start and length, and preview it in place. Cloudflare makes a GIF and Mux an animated WebP; Bunny uses its own preview.
  - **An image:** from an upload collection, set with `poster.imageCollection`.
- **Posters everywhere:**
  - `playback.urls.poster` and `source.poster` follow the editor's choice. `thumbnail` stays a still frame, for lists and social cards.
  - Cloudflare's player and Mux Player receive custom posters as their `poster`.
  - On Bunny, the choice is saved at Bunny itself.
- **Seek previews (storyboards)** for any player: `playback.urls.storyboard` and `source.storyboard` hold a WebVTT thumbnails track.
  - It's Mux's own, or generated by the plugin for Cloudflare from its frame thumbnails and served at a signed URL. Bunny has none.
  - Vidstack, Plyr, Video.js and Media Chrome take it directly.
  - `useStoryboard`, `parseStoryboardVtt` and `storyboardCueAt` help other players; [`examples/players/StoryboardSeekBar.tsx`](./examples/players/StoryboardSeekBar.tsx) adds hover previews to the hls.js player.
- **Providers declare poster support** with `capabilities.posterFrame`, `animatedPoster` and `storyboard`, plus `frameUrl()` and `posterChoices()`. New endpoints: `GET /:id/poster-choices` and `GET /storyboard/:id.vtt`.
- `hls.js` is now a dependency. It's used by the admin's poster preview and loaded only when that opens.

### Fixed

- **"Document has changed" in the admin:**
  - **Symptom:** opening a video, then editing it, could show Payload's "document has changed since you opened it" dialog.
  - **Cause:** the captions and downloads panels saved the document on every load, even when nothing had changed.
  - **Fix:** they now save only real changes.
- **Provider state after editing:** after an editor's change was pushed to the provider, the provider's latest state wasn't stored on the document (for example, Bunny's new thumbnail file).

## 0.2.0 (2026-12-04)

**`payload-cf-stream` is now `payload-video-streaming`**, with **Cloudflare Stream, Mux and Bunny Stream** providers. The plugin is split into a provider-neutral core and one provider per service; Cloudflare behaviour is unchanged. This is a clean break with no compatibility layer: see [Migrating from payload-cf-stream](./docs/migrating-from-payload-cf-stream.md).

This release includes everything from the 0.2.0-beta.0 and 0.2.0-beta.1 prereleases.

### Breaking changes

- Package `payload-cf-stream` → `payload-video-streaming`; repository `BarakChamo/payload-video-streaming`. Entry points: `.`, `./client`, `./rsc`, `./react`, `./cloudflare`, `./mux`, `./bunny`, `./testing`.
- `cfStreamPlugin` → `videoPlugin`, `cfStreamVideoField` → `videoField`, `cfStreamVideoBlock` → `videoBlock` (default slug `video`, interface `VideoBlock`), `cfStreamBlockReferences` → `videoBlockReferences`, `getCFStream` → `getVideo`, `cfStreamOptionsFromEnv` → `videoOptionsFromEnv`.
- Cloudflare options move into `cloudflareStream()` from `payload-video-streaming/cloudflare`: `accountId`, `apiToken`, `apiBaseUrl`, `customerCode`, `deliveryBaseUrl`, `signingKey`, `webhook`, `fetch`, `upload.maxDurationSeconds`, `upload.directUploadMaxBytes`, `upload.tusChunkSize`, `upload.allowedOrigins`, `upload.expiryMinutes`, `upload.watermarkUID`, `upload.scheduledDeletionDays`, `playback.accessRules`, `playback.iframe` and `playback.thumbnail`. `videoPlugin` requires `providers` unless `disabled`.
- `deleteFromCloudflare` → `deleteFromProvider`; `upload.requireSignedURLs` → `upload.signedPlayback`; `upload.thumbnailTimestampPct` → `upload.thumbnailTime` (seconds). Per-call access rules: `getPlayback(doc, { providerOptions: { accessRules } })`. The Cloudflare client and `signToken()` live on the provider: `getVideo(payload).provider('cloudflare')`.
- Collection: default slug `cf-stream-videos` → `videos`. Fields `streamUID` → `assetId`, `encodingProgress` → `progress`, `requireSignedURLs` → `signedPlayback`, `thumbnailTimestampPct` → `thumbnailTime`, `replacedStreamUID` → `replacedAssetId`, `cloudflare` → `providerData`; new `provider`, `playbackId` and `uploadId`. `status` values are neutral.
- Jobs task `cfStreamSyncPending` → `videoSyncPending`, default queue `cf-stream` → `videos`.
- REST: the webhook moved from `/webhook` to `/webhook/:provider`. `POST /upload` takes `signedPlayback` and returns `{ id, provider, assetId?, upload }` instead of `{ id, uid, method, uploadURL, tusChunkSize }`; `POST /import` takes `signedPlayback`. Playback has `provider`, `assetId`, `signedPlayback` instead of `uid`, `requiresSignedURLs`, and `urls.dash`/`urls.watch` are optional. Provider errors return `provider` and `providerErrors` instead of `cloudflareErrors`. Caption and download states use `processing` instead of `inprogress`, and downloads `percent` instead of `percentComplete`.
- Admin: `useStreamUpload` → `useVideoUpload`, `StreamApiError` → `VideoApiError`; test ids `cf-stream-*` → `video-*`.
- Testing: `FakeStream`/`startFakeStream` → `FakeCloudflareStream`/`startFakeCloudflareStream`; the bin is `payload-video-streaming-fake` (`--provider cloudflare`), and its environment variables are `VIDEO_FAKE_*`.

### Features

- **Mux** (`payload-video-streaming/mux`): `muxVideo()` with resumable chunked browser uploads, import by URL, server uploads, signed playback per video (switching swaps the playback ID; tokens are signed per audience: video, poster, animated preview, storyboard), uploaded and generated captions, MP4 and audio downloads, webhooks (`Mux-Signature`) and adopting an existing environment. Standalone helpers: `MuxClient`, `signMuxToken`, `verifyMuxWebhookSignature` and URL builders. Mux's own variables (`MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_SIGNING_KEY_ID`, `MUX_SIGNING_KEY_PRIVATE`, `MUX_WEBHOOK_SECRET`, …) via `muxOptionsFromEnv()`. Setup: [docs/providers/mux.md](./docs/providers/mux.md).
- **Bunny Stream** (`payload-video-streaming/bunny`): `bunnyStream()` with tus uploads straight to Bunny (signed by your server), import by URL, server uploads, library-wide signed playback (embed view tokens and CDN directory tokens, so HLS segments inherit them), MP4 fallback downloads, caption upload and AI transcription, webhooks verified with the library's Read-Only API key, and adopting an existing library. `BUNNY_*` variables via `bunnyOptionsFromEnv()`. Setup: [docs/providers/bunny.md](./docs/providers/bunny.md).
- **Captions served from a URL** for providers that fetch them (Mux): the plugin keeps the file in Payload's KV store and serves it at a signed, one-hour URL (`GET /api/<collection>/caption-source/:file`).
- **Admin follows each provider:** "Signed playback" is read-only for providers that sign per library, "Allowed origins" and "Poster time" are hidden where they can't be changed per video, and pending uploads are cancelled when a video is replaced or deleted before its upload finished.
- **Providers.** `videoPlugin({ providers: [cloudflareStream({ … })] })`. Providers implement the public `VideoProvider` interface and declare `capabilities`; the admin panels and endpoints follow them, and unsupported features answer `501` with a clear message. Several providers can be configured at once (`defaultProvider`, a provider select in the uploader); each document records its provider.
- **Neutral statuses:** `waiting`, `queued`, `processing` (with `progress` when the provider reports it), `ready`, `error`.
- **Per-provider webhooks** at `POST /api/videos/webhook/:provider`, with duplicate deliveries dropped by event id. `syncPending`, `sync` and `adoptExisting` work through the provider interface, including providers that create the asset after the upload (pending uploads are resolved first).
- **Upload protocols.** `POST /upload` returns a `DirectUpload` (`post`, `tus` or `put-chunked`); the admin uploader and `useVideoUpload` handle all three, and `tus-js-client` is only loaded when a tus upload starts. `ChunkedUpload` implements `put-chunked`.
- **Video block** (`videoBlock()`) for layout builders and Lexical rich text: a video, an optional caption and player settings (autoplay, muted, loop, controls, start time, aspect ratio, default captions). Block rows in the admin show the video's thumbnail and title.
  - `videoBlock: true` registers it in `config.blocks`. Reference it by slug with `videoBlockReferences()` (the right shape for Payload 3 and 4) or `BlocksFeature({ blocks: ['video'] })`.
- **`payload-video-streaming/react`** renders videos in any React app, in Server or Client Components:
  - `Video` for video fields, `VideoBlock` for blocks and `videoJSXConverters()` for rich text. The default is the provider's iframe player, with no client-side JavaScript. Iframe player options are mapped per provider in a plain table (`IFRAME_PARAMS`).
  - **Any player:** pass a `player` component that receives `{ source, options, title }`, where `source` has plain `hls`, `iframe` and `poster` URLs (plus `dash` and `watch` on Cloudflare) and the `provider`. There's no player abstraction to learn and no player dependency. See `examples/players` for hls.js, native video, Video.js, Vidstack, Shaka, dash.js and mobile apps.
  - `getVideoSource()` and the `useVideoSource()` hook. Unpopulated videos, and private videos the server couldn't sign, are fetched in the browser with the visitor's session.
- **Tokens outlast the video:** signed playback tokens last at least `duration × 2 + 10 minutes` (capped at the provider's maximum), so they never expire mid-playback. Configure with `playback.coverDuration`; an explicit `expiresIn` still wins.
- **`collection.access`:** pass access functions for the videos collection directly. The default is unchanged (Payload's: logged-in users only); set `{ read: () => true }` to show videos to visitors of a public site.
- **`thumbnailTime`** (seconds) replaces Cloudflare's 0–1 fraction. A poster time chosen before Cloudflare knows the duration is applied once the video is ready.
- **`videoOptionsFromEnv()`** configures every provider whose variables are present. New core variables `VIDEO_DEFAULT_PROVIDER`, `VIDEO_SIGNED_PLAYBACK`, `VIDEO_TOKEN_TTL_SECONDS` and `VIDEO_SYNC_CRON` (the old `CLOUDFLARE_STREAM_*` names are still read), and `CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES`.
- **Migration:** `migrateFromCfStream()` and `npx payload-video-streaming migrate-cf-stream` copy `payload-cf-stream` documents into the new collection (`cfStreamLegacyCollection()`), or migrate them in place under the old slug (`cfStreamLegacyFields()`). Idempotent, with a dry run.
- **Testing:** fakes for all three providers (`FakeCloudflareStream`, `FakeMux`, `FakeBunnyStream`, and `--provider cloudflare|mux|bunny` in the fake CLI). Every fake implements `FakeProviderServer` (`providerOptions`, `addAsset`, `setStatus`, `simulateUpload`, `buildWebhook`, `localSigningOptions`, and `POST /__fake/assets/:id/status`); `startFake(id)` and `FAKE_PROVIDERS` pick one by id. The fake can serve real HLS media (`hlsFixtureDir`, or `--hls-fixture` in the CLI), so players can be tested against it.
- **Smaller, safer install.** Providers are called through their REST APIs with `fetch`; provider SDKs are dev dependencies used for types only. CI checks that `dist/` never references them and that the unpacked size stays within a budget.
- **Rendering guide and examples:** [docs/rendering.md](./docs/rendering.md) covers which component to use for video fields, blocks, rich text, your own blocks, a page per video and client-only apps, plus who can watch and caching. New examples:
  - your own block with a background video and a custom player ([custom-block](./examples/frontend/custom-block/));
  - a page per video with Open Graph metadata ([video-page](./examples/frontend/video-page/page.tsx));
  - a client-only player ([client-side](./examples/frontend/client-side/ClientOnlyVideo.tsx)).
- **Member uploads:** let your site's users upload their own videos. See [docs/member-uploads.md](./docs/member-uploads.md).
  - `ownership` records each video's uploader in an `owner` relationship.
  - `moderation` holds uploads for review.
  - `upload.maxFileSize`, `upload.allowedTypes`, `upload.maxDurationSeconds` and `upload.validate` (e.g. quotas) refuse uploads before anything reaches the provider.
  - New access helpers: `ownerOr()`, `approvedOrOwner()`, `isVideoOwner()`, `isApprovedVideo()` and `anyOf()`.
  - New in `payload-video-streaming/react`: a drop-in `VideoUploader` form and a `useVideoStatus()` hook.
  - Example: [`examples/frontend/member-upload`](./examples/frontend/member-upload).
- **Lifecycle hooks:** `hooks.afterStatusChange`, `hooks.onReady` and `hooks.onError` run whenever a video's status changes, whatever changed it.
- **Bulk upload:** dropping or picking several files on the videos list uploads them as separate videos.
  - Uploads run 3 at a time, each with progress, pause, cancel and retry.
  - Exported as `BulkUploader` and the `useUploadQueue()` hook.
- **Upload from any video field:** `videoField()` (and the video block) shows "Upload new video" next to the picker; the new video is selected when the upload finishes. Opt out with `videoField({ upload: false })`.
  - **Regenerate your import map** (`payload generate:importmap`) after upgrading.
- **Webhook setup:**
  - **`npx payload-video-streaming webhooks`** prints, for every provider configured in the environment, the exact URL to register, where the secret goes and step-by-step instructions.
    - `--register cloudflare` registers the URL through Cloudflare's API and prints the secret. It won't replace another registered URL without `--force`.
    - `--check` tests deployed endpoints: whether each one is reachable and has its secret set.
  - **Admin status:** the videos list shows each provider's webhook state: off, waiting for a first delivery, working, or refusing deliveries (with the reason). Each line has the URL and setup steps.
  - **`GET /webhooks/status` and `webhookStatus()`** give the same information to monitoring and server code.
  - **Clearer messages:** refused signatures now log which secret to check and where its value comes from. "Not configured" answers name the variable that turns webhooks on.
  - **New guide:** [docs/webhooks.md](./docs/webhooks.md).
  - Providers describe their setup with `webhookSetup`.
- **`uploadVideoFile()`:** the browser upload engine without React (all three protocols, pause, resume and cancel). `useVideoUpload`, the bulk queue and `VideoUploader` are built on it.
  - It's exported from `payload-video-streaming/client` and `/react`.
  - `POST /upload` accepts the file's MIME `type`.

### Changed since 0.2.0-beta.0

- **Logged-out visitors can watch embedded videos** (`playback.embedded`, on by default).
  - Previously, visitors who couldn't read the videos collection got only the video's id on pages that embed it, so it didn't play. Under Payload's default access (logged-in users only), logged-out visitors couldn't watch any video.
  - Now, anyone who can read a document can watch the videos it embeds: video fields, video blocks, your own blocks containing a `videoField()`, and rich text.
  - Restricted videos stay hidden: signed playback, unapproved videos with `moderation`, and those `access.playback` denies.
  - Video documents still can't be listed or fetched by id without read access.
  - Set `playback.embedded: false` for the previous behaviour.
- **`access.playback` now also applies to reads:** when it denies a reader, the virtual `playback` field has no URLs, including for unsigned videos. Before, it only controlled signed tokens on reads and the playback endpoint.

### Fixed

- Browser uploads with tus no longer stall when the provider sets no chunk size (tus-js-client turned an undefined `chunkSize` into `NaN` and sent empty requests).
- Cancelling a tus upload no longer throws an unhandled rejection when the provider doesn't support tus termination.
- Saving a document after a two-step upload (Mux) no longer overwrites `assetId`, `playbackId` and `uploadId` with the empty values the form loaded.
- **Admin, after replacing a video:** the player and the captions and downloads panels could show "This document has no video yet" until the page was reloaded, when the provider finished the replacement quickly (seen on Mux). The admin now waits for the re-read document before leaving replace mode, and the panels reload when the video changes.
- **`examples/players/HlsJsPlayer.tsx`** prefers hls.js wherever Media Source Extensions exist and falls back to native HLS only without them. Recent Chrome reports native HLS support, so the example skipped hls.js there.

### Documentation

- **Bunny Stream, verified against a real library:** the live suite and the admin and frontend E2E suite pass against a real Bunny library. The guide now covers what that showed: the standard encoding queue can hold new videos at 0% for a long time (Premium encoding didn't), "Block direct URL file access" answers `403` to requests without a `Referer`, `POST /videos/fetch` returns the new video's id, and MP4 fallback names.
- **Bunny's player:** [`examples/players/BunnyPlayer.tsx`](./examples/players/BunnyPlayer.tsx) controls Bunny's iframe player with player.js (play, pause, seek, events), checked against a real library, and the players guide has a Bunny section.
- **Mux, verified against a real environment:** the live suite passes; the guide lists what that confirmed.
- `.env.example` covers Mux and Bunny.

### Testing

- **E2E runs without the dev app's autoLogin,** so frontend pages are tested as real logged-out visitors (autoLogin had signed every visitor in as the admin). The admin tests sign in through the login API.
- `useUploadQueue` has unit tests: concurrency, order, pause, cancel, retry, failures and StrictMode.
- **Webhooks verified against real accounts for all three providers:** each provider's signed webhook alone moved a real upload to `ready`. The Cloudflare delivery test can now reuse an existing public URL (`VIDEO_LIVE_WEBHOOK_PUBLIC_URL`).
- **Real webhook delivery for Mux and Bunny:** `test/live/webhook-delivery-mux.test.ts` and `webhook-delivery-bunny.test.ts` serves Payload on a fixed port behind a public URL (e.g. a cloudflared tunnel). It then checks that the provider's signed webhooks alone move an upload to `ready`.
- `VIDEO_LIVE_DNS_OVER_HTTPS=true` resolves provider hosts over DNS-over-HTTPS in live tests, cleanup scripts and real-provider E2E runs, for networks whose DNS returns fake answers (some VPNs and proxies).
- Real-provider E2E runs (`E2E_REAL_PROVIDER=1`) now only see the selected provider's account, and the dev app uses `VIDEO_PROVIDER` as the default provider when `.env` configures several.

## 0.1.2-beta.0 (2026-12-01)

- Releases are now published from GitHub Actions with npm trusted publishing, so each version carries a verified [provenance statement](https://docs.npmjs.com/generating-provenance-statements) linking it to its source commit and build.

## 0.1.1 (2026-12-02)

- First release on npm: `npm install payload-cf-stream`.
- The package now exports `payload-cf-stream/package.json`, so tools can read its version.

## 0.1.0 (2026-12-01)

Initial release.

### Features

- `cfStreamPlugin()` for Payload CMS **3 (≥3.94)** and **4 (beta)**, from a single package.
- A `cf-stream-videos` collection backed by Cloudflare Stream. Status, duration, dimensions, size, error details, captions and downloads are mirrored onto each document.
- Direct creator uploads from the browser: basic POST for files ≤200 MB and resumable **tus** uploads above that (configurable threshold and chunk size).
- Import by URL (`/stream/copy`) and server-side uploads (`getCFStream(payload).uploadFile()`).
- Playback URLs (HLS, DASH, iframe, watch, thumbnail, MP4) through a virtual `playback` field and a `GET /:id/playback` endpoint.
- Signed URLs: per-video `requireSignedURLs`, local RS256 self-signing (PEM or JWK, plain or base64), a fallback to Cloudflare's `/token` API, access rules, and an `access.playback` hook.
- Webhooks (optional): HMAC-SHA256 verification with a clock-skew tolerance, and support for both documented error-field spellings.
- Webhook-free status sync: `syncPending()`, `POST /sync-pending`, and an opt-in `cfStreamSyncPending` Payload jobs task with a configurable cron (`syncPendingTask.cron` or `CLOUDFLARE_STREAM_SYNC_CRON`), queue and autoRun. Videos that vanished from Cloudflare are marked `error`.
- `adoptExisting()`: create documents for videos already in a Cloudflare account (paginated, idempotent, optional `creator` filter).
- Two-way sync: edits to signed URLs, allowed origins, poster position, title and `meta` are pushed to Cloudflare *before* the database write, so a Cloudflare error aborts the update on every adapter.
- Deleting a document deletes its Cloudflare video. Replacing a video keeps the original until the replacement is ready.
- Admin UI:
  - uploader with progress, pause, resume and cancel
  - live status with polling (works without webhooks)
  - embedded player
  - "Replace video"
  - caption manager (upload `.vtt`, AI generation, delete)
  - downloads panel (MP4 and audio)
  - list thumbnails
  - list-view upload and import
- `cfStreamVideoField()` relationship helper, plus `cfStreamOptionsFromEnv()`.
- Full configuration surface:
  - `apiBaseUrl` and `deliveryBaseUrl` (custom or regional hosts)
  - customer-code auto-discovery
  - watermark, default poster, scheduled deletion and max duration
  - upload URL expiry and creator
- `payload-cf-stream/cloudflare`: framework-agnostic client, URL builders, token signing and webhook verification.
- `examples/`: type-checked examples (basic, private videos, webhook-free sync, frontend players, custom uploads, server scripts, testing with the fake).
- Caption and download errors (e.g. Cloudflare's "Missing Audio" for AI captions) stay visible in the admin instead of being cleared by background refreshes.
- Fake server: `publicUrl` option (`--public-url`, `CF_STREAM_FAKE_PUBLIC_URL`) and `PORT` support, for running behind proxies such as portless.
- Network failures reaching Cloudflare are retried for idempotent requests and reported as `CloudflareStreamError` (HTTP 502 from endpoints) instead of a generic 500.
- `WEBHOOK_SIGNATURE_HEADER` exported from `payload-cf-stream/cloudflare`.
- `POST /sync-pending` only refreshes documents the caller may update (respects where-constraint access).
- `payload-cf-stream/testing` and the `payload-cf-stream-fake` CLI: an in-memory Cloudflare Stream emulator for local development and tests.
