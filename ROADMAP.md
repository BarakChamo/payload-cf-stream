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
- **Storyboards (seek previews):** Mux `storyboard.vtt` (already built and signed in `src/providers/mux/urls.ts`, but dropped from the neutral playback URLs); Bunny has a thumbnail sprite directory on `/play` (format unverified); Cloudflare has none. Add an optional `storyboard` playback URL plus a capability flag.
- **Chapters and AI metadata:** Mux chapters text tracks plus Robots jobs (`generate-chapters`, `summarize`); Bunny `chapters` on the video plus `POST /videos/{id}/smart` (title, description, chapters). Cloudflare has neither. Editors review generated text before it's published, like generated captions.
- **Single-provider options:** Cloudflare direct-upload `expiry` and `scheduledDeletion`; Bunny `enabledResolutions` at upload and a custom thumbnail image (`POST /videos/{id}/thumbnail`).
- **Provider verification:** run each provider's opt-in live suite with real accounts and confirm the behaviours listed as unverified in its guide.

The Cloudflare details below were checked against the [Stream docs](https://developers.cloudflare.com/stream/) and [API reference](https://developers.cloudflare.com/api/resources/stream/) in December 2026. Re-check them when work starts, because the API changes.

## At a glance

| Feature | Area | Size | Notes |
| --- | --- | --- | --- |
| [Thumbnail features](https://github.com/BarakChamo/payload-video-streaming/issues/1) | Editor experience, frontend | M | Animated GIFs, thumbnail variants, poster wiring, frame-URL API ([#1](https://github.com/BarakChamo/payload-video-streaming/issues/1)) |
| Storyboards | Frontend | S | Mux built already; Bunny partly |
| Chapters and AI metadata | Content | M | Mux and Bunny |
| [Thumbnail picker](#thumbnail-picker) | Editor experience | S | `thumbnailTime` is already synced; this adds the UI |
| [Viewing stats](#viewing-stats) | Insight | M | Needs the Account Analytics token permission |
| [Storage and lifecycle](#storage-and-lifecycle) | Insight | S | The storage-usage API call already exists in the client |
| [Clipping](#clipping) | Editing | M | Creates a new video from a time range |
| [Extra audio tracks](#extra-audio-tracks) | Editing | M | Dubs and other languages ([#4](https://github.com/BarakChamo/payload-video-streaming/issues/4)) |
| [Watermark profiles](#watermark-profiles) | Editing | M | Today only a watermark ID can be passed at upload ([#3](https://github.com/BarakChamo/payload-video-streaming/issues/3)) |
| [Admin translations](#admin-translations) | Editor experience | S–M | Payload's i18n for the plugin's UI strings |
| [Localized captions](#localized-captions) | Content | M | Map Payload locales to caption languages |
| [Live video](#stream-live) | Live video | L | Live inputs, recordings, restreaming, across all three providers |
| [Multi-tenant provider selection](#multi-tenant-provider-selection) | Platform | M | Several accounts can be configured already; this picks one per tenant |

## Editor experience

### Thumbnail picker

Builds on the frame-URL and poster APIs from [#1](https://github.com/BarakChamo/payload-video-streaming/issues/1).


Scrub through the video in the admin and click "Use this frame" to set the poster.
- **Cloudflare:** `thumbnailTimestampPct` on the video is a fraction of the duration (0.0 to 1.0). Thumbnail URLs also accept a `time` parameter for previews.
- **Plugin:** a scrubber with live thumbnail previews in the video field. Saving writes `thumbnailTime` (seconds) through the existing update sync, which converts it for Cloudflare.

### Admin translations

Move the plugin's admin strings into Payload's i18n system. The plugin would ship English, accept translations through the plugin options, and welcome community translations.

## Insight

### Viewing stats

Minutes viewed and view counts per video, over a selectable period, shown in the video's sidebar and optionally as a column in the list view.
- **Cloudflare:** the GraphQL Analytics API dataset `streamMinutesViewedAdaptiveGroups`, filtered by video `uid`. The API token needs the **Account Analytics** read permission.
- **Plugin:** a cached server endpoint, so the token stays on the server, and a small chart in the admin. If the token lacks the permission, the admin shows a clear message instead of failing.

### Storage and lifecycle

- A storage dashboard showing minutes stored against your plan limit (`GET /stream/storage-usage`, already wrapped by the client).
- An editable `scheduledDeletion` date per video. Cloudflare requires it to be at least 30 days after upload, and clips don't inherit it.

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

- **Upload flows:** bulk upload from the list view ([#2](https://github.com/BarakChamo/payload-video-streaming/issues/2)), uploading from any video field, member uploads from the frontend (ownership, moderation, upload rules, `VideoUploader`), and lifecycle hooks.
- **Video block and players** ([#5](https://github.com/BarakChamo/payload-video-streaming/issues/5)): `videoBlock()` for layout builders and Lexical, and `payload-video-streaming/react` with `Video`, `VideoBlock`, `videoJSXConverters` and bring-your-own-player support.
- **Provider-neutral core** (`payload-video-streaming`): the `VideoProvider` interface, Cloudflare Stream as `cloudflareStream()`, per-provider webhooks, and a migration from `payload-cf-stream`.
- **Mux** (`muxVideo()`) and **Bunny Stream** (`bunnyStream()`) providers, with fakes, the full test matrix and setup guides ([plan](./docs/plans/multi-provider.md)).
