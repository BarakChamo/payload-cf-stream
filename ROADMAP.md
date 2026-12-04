# Roadmap

Possible features for `payload-video-streaming`. Nothing here is a commitment, and the order may change based on feedback. To push something up the list, comment with your use case on its issue or open a [feature request](https://github.com/BarakChamo/payload-video-streaming/issues/new/choose).

Sizes are rough: **S** is about a day, **M** a few days, **L** a week or more. Every item includes fake-provider support, tests on Payload 3 and 4, and docs.

## Providers

Cloudflare Stream, Mux and Bunny Stream are supported (see the README's feature table and [docs/providers](./docs/providers)). Items below were first written for Cloudflare; each one notes where Mux and Bunny differ, and work on any of them covers every provider that supports the feature:

- **Watermarks:** Cloudflare watermark profiles, Mux `overlay_settings` per asset, Bunny library-wide watermark settings.
- **Extra audio tracks:** Cloudflare audio tracks API, Mux audio `tracks`, Bunny library-level multi-audio.
- **Clipping:** Cloudflare `/stream/clip`, Mux clips from `mux://assets/{id}` with start/end times; Bunny has none.
- **Viewing stats:** Cloudflare GraphQL analytics, Bunny statistics endpoints (`/library/{id}/statistics?videoGuid=`, `/videos/{id}/heatmap`), Mux Data API engagement per asset.
- **Live video:** Cloudflare Stream Live, Mux live streams, Bunny live — to be planned for all three together.
- **Chapters and AI metadata:** Mux chapters text tracks plus Robots jobs (`generate-chapters`, `summarize`); Bunny `chapters` on the video plus `POST /videos/{id}/smart` (title, description, chapters). Cloudflare has neither. Editors review generated text before it's published, like generated captions.
- **Single-provider options:** Bunny `enabledResolutions` at upload. (Cloudflare's upload `expiry` and `scheduledDeletion` are options already: `upload.expiryMinutes`, `upload.scheduledDeletionDays`.)
- **Provider verification:** the behaviours still listed as unverified in each guide, e.g. Bunny's token authentication (`token_ignore_params`), which needs a library with token authentication turned on.

The Cloudflare details below were checked against the [Stream docs](https://developers.cloudflare.com/stream/) and [API reference](https://developers.cloudflare.com/api/resources/stream/) in December 2026. Re-check them when work starts, because the API changes.

## At a glance

| Feature | Area | Size | Notes |
| --- | --- | --- | --- |
| [Thumbnail features](https://github.com/BarakChamo/payload-video-streaming/issues/1) | Editor experience, frontend | M | Animated GIFs, thumbnail variants, poster wiring, frame-URL API ([#1](https://github.com/BarakChamo/payload-video-streaming/issues/1)) |
| Chapters and AI metadata | Content | M | Mux and Bunny |
| [Viewing stats](#viewing-stats) | Insight | M | Needs the Account Analytics token permission |
| [Storage and lifecycle](#storage-and-lifecycle) | Insight | S | The storage-usage API call already exists in the client |
| [Orphan cleanup](#orphan-cleanup) | Platform | S–M | Finds and deletes provider videos no document references |
| [Clipping](#clipping) | Editing | M | Creates a new video from a time range |
| [Extra audio tracks](#extra-audio-tracks) | Editing | M | Dubs and other languages ([#4](https://github.com/BarakChamo/payload-video-streaming/issues/4)) |
| [Watermark profiles](#watermark-profiles) | Editing | M | Today only a watermark ID can be passed at upload ([#3](https://github.com/BarakChamo/payload-video-streaming/issues/3)) |
| [Localized captions](#localized-captions) | Content | M | Map Payload locales to caption languages |
| [Live video](#stream-live) | Live video | L | Live inputs, recordings, restreaming, across all three providers |
| [Multi-tenant provider selection](#multi-tenant-provider-selection) | Platform | M | Several accounts can be configured already; this picks one per tenant |

## Insight

### Viewing stats

Minutes viewed and view counts per video, over a selectable period, shown in the video's sidebar and optionally as a column in the list view.
- **Cloudflare:** the GraphQL Analytics API dataset `streamMinutesViewedAdaptiveGroups`, filtered by video `uid`. The API token needs the **Account Analytics** read permission.
- **Plugin:** a cached server endpoint, so the token stays on the server, and a small chart in the admin. If the token lacks the permission, the admin shows a clear message instead of failing.

### Storage and lifecycle

- A storage dashboard showing minutes stored against your plan limit (`GET /stream/storage-usage`, already wrapped by the client).
- An editable `scheduledDeletion` date per video. Cloudflare requires it to be at least 30 days after upload, and clips don't inherit it.

### Orphan cleanup

Deleting a document deletes its provider video, but when that provider call fails (an outage, a revoked token), the document is gone and the video stays, referenced by nothing. Videos uploaded straight to the provider, or left from documents deleted with `deleteFromProvider: false`, end up the same way.

- **Find:** page through each provider's videos (`listAssets`, already used by `adoptExisting()`) and report the ones no document references by asset id, including `replacedAssetId`. Filter by `creator`, so videos other apps put in a shared account aren't touched.
- **Review, then delete:** a dry run by default, listing what would be deleted (id, title, created date, size or duration). Deleting needs an explicit confirmation, and skips videos newer than a grace period, so uploads in progress aren't removed.
- **Where:** a server API call (`getVideo(payload).cleanupOrphans({ dryRun, olderThanDays, creator })`), a CLI command (`npx payload-video-streaming orphans`), and an optional jobs task. The admin could show the count with a review screen for users with unrestricted `delete` access.
- **Failed deletes:** log the provider video so the next cleanup run picks it up, rather than retrying inside the delete request.
- **Providers:** Cloudflare, Mux and Bunny all list and delete videos. Mux uploads that never became assets expire on their own.

## Editing

### Clipping

Choose a start and end time in the admin to create a new video document from part of an existing one.
- **Cloudflare:** `POST /stream/clip` with `clippedFromVideoUID`, `startTimeSeconds` and `endTimeSeconds`, plus an optional `watermark.uid`.
- **Plugin:** a "Create clip" action. The new document is linked to its source and settles to ready through the existing webhook and sync paths.

### Extra audio tracks

Upload dubbed or alternative-language audio for a video and choose the default track.
- **Cloudflare:** `GET /stream/{id}/audio`, `POST /stream/{id}/audio/copy` (add a track from a URL), and `PATCH`/`DELETE /stream/{id}/audio/{audioId}`. Tracks have `label`, `default` and `status`.
- **Plugin:** an "Audio tracks" panel like the existing captions panel. The request body for `audio/copy` still needs checking against the docs.

### Watermark profiles

Manage watermark profiles (image, opacity, padding, scale, position) in the admin, choose one per upload, and set a default in the plugin options.
- **Cloudflare:** `GET`/`POST /stream/watermarks` and `GET`/`DELETE /stream/watermarks/{id}`. It's unconfirmed whether profiles can be created from a URL as well as by file upload.
- **Plugin:** a small `video-watermarks` collection, or a field in the plugin settings.

## Content and frontend

### Localized captions

When Payload localization is on, map each locale to a caption language. That would show which locales are missing captions and generate AI captions for them where Cloudflare supports the language.

## Live video

### Stream Live

The largest gap today. It would become "Live video" across all providers. For Cloudflare it would add a `live-inputs` collection:
- **Ingest details:** RTMPS, SRT and WebRTC (WHIP) addresses and keys, each with a copy button, shown only to users allowed to manage the stream.
- **Live status:** connected, reconnecting or disconnected. Cloudflare delivers connection events (`live_input.connected`, `live_input.disconnected`, `live_input.errored`) through **Cloudflare Notifications**, not the Stream video webhook, so this needs a second verified webhook route, with polling as a fallback.
- **Live preview:** the iframe player, or WHEP playback for WebRTC inputs. The live input's `preferLowLatency` setting turns on low-latency HLS.
- **Recordings:** with `recording.mode: "automatic"`, each broadcast becomes a regular Stream video linked through its `liveInput` field. The plugin would adopt these as video documents automatically, and could expose `deleteRecordingAfterDays` (at least 30).
- **Restreaming:** manage simulcast outputs (`url` and `streamKey`) per input through `/stream/live_inputs/{id}/outputs`.
- **Testing:** the fake server would need to emulate live inputs and their events. Real end-to-end tests need an RTMP/SRT source such as `ffmpeg` with a looping test pattern.

## Platform

### Multi-tenant provider selection

Several providers (including two Cloudflare accounts, with different `id`s) can already be configured, and each document records its provider. This would pick the provider per request or per tenant, with a compatibility check with `@payloadcms/plugin-multi-tenant`. Cloudflare allows one Stream webhook URL per account; each provider id already has its own webhook route.

## Not planned

- **Media Transformations** (resizing and trimming MP4s stored elsewhere) is a separate Cloudflare product from Stream. It would fit a different plugin.
- **A provider SDK as a runtime dependency.** The plugin calls providers with plain `fetch`; SDKs are only used for their types at development time.

## Done

- **Admin translations** (0.4.0): every admin string goes through Payload's i18n under the `payload-video-streaming` namespace; English ships, and your config's translations override it ([docs](./docs/i18n.md)).
- **Review hardening** (0.3.0–0.4.0): signed playback as one setting per provider, the admin UI on Payload's design tokens and components, embedded videos limited to player fields, field access in endpoint responses, provider endpoint access, and fixes from a review against each provider's docs (see the [changelog](./CHANGELOG.md)).
- **Posters and seek previews:** the poster picker (frames, animated clips, Bunny's thumbnails, images) and WebVTT storyboards for any player (Mux's own, generated for Cloudflare and, since 0.4.0, Bunny).
  - This covers the picker and part of [#1](https://github.com/BarakChamo/payload-video-streaming/issues/1).
  - Still open: frame URLs at arbitrary sizes in the API.
- **Upload flows:** bulk upload from the list view ([#2](https://github.com/BarakChamo/payload-video-streaming/issues/2)), uploading from any video field, member uploads from the frontend (ownership, moderation, upload rules, `VideoUploader`), and lifecycle hooks.
- **Video block and players** ([#5](https://github.com/BarakChamo/payload-video-streaming/issues/5)): `videoBlock()` for layout builders and Lexical, and `payload-video-streaming/react` with `Video`, `VideoBlock`, `videoJSXConverters` and bring-your-own-player support.
- **Provider-neutral core** (`payload-video-streaming`): the `VideoProvider` interface, Cloudflare Stream as `cloudflareStream()`, per-provider webhooks, and a migration from `payload-cf-stream`.
- **Mux** (`muxVideo()`) and **Bunny Stream** (`bunnyStream()`) providers, with fakes, the full test matrix and setup guides ([plan](./docs/plans/multi-provider.md)).
