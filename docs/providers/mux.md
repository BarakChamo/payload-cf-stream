# Mux

`muxVideo()` stores videos on [Mux Video](https://www.mux.com/video). It talks to the Mux REST API with `fetch`: nothing from Mux is installed in your app (`@mux/ts` is a development dependency of this package, used only to check our types).

```ts
import { videoPlugin } from 'payload-video-streaming'
import { muxVideo } from 'payload-video-streaming/mux'

videoPlugin({
  providers: [
    muxVideo({
      tokenId: process.env.MUX_TOKEN_ID!,
      tokenSecret: process.env.MUX_TOKEN_SECRET!,
      // Only for private (signed) videos:
      signingKey: { keyId: process.env.MUX_SIGNING_KEY_ID!, privateKey: process.env.MUX_SIGNING_KEY_PRIVATE! },
      // Optional, see "Webhooks":
      webhook: { secret: process.env.MUX_WEBHOOK_SECRET },
    }),
  ],
})
```

Or let `videoOptionsFromEnv()` read the variables below. A complete config is in [`examples/mux/payload.config.ts`](../../examples/mux/payload.config.ts).

## Setup

1. **Access token.** In the Mux dashboard, open *Settings → Access Tokens* and create a token for the environment you'll use (a separate *Development* environment for local work is a good idea) with **Mux Video: Read and Write**. That's `MUX_TOKEN_ID` and `MUX_TOKEN_SECRET`.
2. **Signing key** (only for signed playback). Create one with a token that also has **System: Write**, either in the dashboard (*Settings → Signing Keys*) or with the script below. Mux shows the private key once, as a base64-encoded PEM; store it as it is.

   ```sh
   MUX_TOKEN_ID=… MUX_TOKEN_SECRET=… npx tsx examples/server-scripts/setup-mux.ts
   # MUX_SIGNING_KEY_ID=…
   # MUX_SIGNING_KEY_PRIVATE=LS0tLS1CRUdJTi…
   ```

   The script calls `POST /system/v1/signing-keys` through the plugin's `MuxClient`. The plugin also accepts a raw PEM (PKCS#1 or PKCS#8, with real or `\n`-escaped newlines).
3. **Webhook** (optional). In *Settings → Webhooks*, add `https://<your site>/api/videos/webhook/mux` (`videos` is the collection slug) and copy its signing secret into `MUX_WEBHOOK_SECRET`. Without a webhook, enable `syncPendingTask` (or leave the admin open: it polls while a video processes).
4. **`serverURL`.** Mux imports caption files from a URL, so the plugin publishes each uploaded caption file at a short-lived signed URL on your server (see [Captions](#captions)). Set `serverURL` in your Payload config to a public address; without it, the plugin uses the address of the incoming request.

### Environment variables

| Variable | Option |
| --- | --- |
| `MUX_TOKEN_ID` | `tokenId` (required; enables Mux in `videoOptionsFromEnv()`) |
| `MUX_TOKEN_SECRET` | `tokenSecret` |
| `MUX_SIGNING_KEY_ID` + `MUX_SIGNING_KEY_PRIVATE` | `signingKey` |
| `MUX_WEBHOOK_SECRET` | `webhook.secret` |
| `MUX_API_BASE_URL` | `apiBaseUrl` |
| `MUX_UPLOAD_CORS_ORIGIN` | `upload.corsOrigin` |
| `MUX_VIDEO_QUALITY` (`basic`, `plus`, `premium`) | `upload.videoQuality` |
| `MUX_UPLOAD_TIMEOUT_SECONDS` | `upload.timeoutSeconds` |
| `MUX_TEST_ASSETS` (`1`, `true`) | `upload.test` (free, watermarked test assets that Mux deletes after 24 hours) |
| `MUX_PLAYBACK_RESTRICTION_ID` | `playback.playbackRestrictionId` |
| `MUX_DATA_ENV_KEY` | `data.envKey` (public Mux Data environment key, for `monitorMuxData`) |

The first five are the names Mux's own SDKs read.

### Options

| Option | Default | |
| --- | --- | --- |
| `tokenId`, `tokenSecret` | required | HTTP Basic credentials of the access token |
| `signingKey` | none | `{ keyId, privateKey }`, for signed playback |
| `webhook` | disabled | `{ secret, toleranceSeconds = 300 }` |
| `upload.corsOrigin` | the browser's `Origin`, else `*` | `cors_origin` of direct uploads |
| `upload.chunkSize` | 16 MiB | browser upload chunk size, rounded down to a multiple of 256 KiB |
| `upload.timeoutSeconds` | 3600 | how long an unused upload URL stays valid (60 s to 7 days) |
| `upload.videoQuality` | Mux's | `basic`, `plus` or `premium` |
| `upload.maxResolutionTier` | Mux's (1080p) | `1080p`, `1440p` or `2160p` |
| `upload.test` | false | create Mux test assets |
| `upload.serverUploadTimeoutMs` | 60000 | how long `uploadFile()` waits for Mux to create the asset |
| `playback.thumbnail` | none | `{ time, width, height, fit_mode }` for posters |
| `playback.animated` | none | `{ start, end, width, height, fps }` for animated previews |
| `playback.playbackRestrictionId` | none | added to every signed token |
| `data.envKey` | none | Mux Data environment key (public), added to playback as `muxDataEnvKey` for [`monitorMuxData`](#your-own-player-with-mux-data) |
| `delivery` | Mux hosts | `{ stream, image, player }` base URLs, e.g. a Mux custom domain |
| `apiBaseUrl` | `https://api.mux.com` | |
| `id`, `label` | `mux`, `Mux` | set `id` when you configure two Mux environments |

## What's supported

| Feature | Mux | Notes |
| --- | --- | --- |
| Browser uploads | yes | `put-chunked`: resumable `PUT`s with `Content-Range` to a one-time URL, in 256 KiB multiples; pause, resume and cancel work |
| Import from URL | yes | `POST /video/v1/assets` with `inputs[].url` |
| Server uploads | yes | a direct upload sent from the server, then the plugin waits for the asset; each chunk is retried on network errors, `429` and `5xx` |
| Encoding progress | yes | Mux reports `progress` while transcoding non-standard input and while optimizing; while ingesting it's 0, so the admin shows no percentage |
| Signed playback | yes, optional (off by default), for all videos | `signedPlayback` (`MUX_SIGNED_PLAYBACK`); needs a signing key; switching swaps playback ids (below) |
| Allowed origins per video | no | use a [playback restriction](https://www.mux.com/docs/guides/secure-video-playback) (`playback.playbackRestrictionId`) for the whole environment |
| Poster frame | yes | any frame; the asset's `thumbnail_time`, set once the video is ready (kept below its duration). Clearing the field calls `DELETE /video/v1/assets/{id}/thumbnail-time`, back to Mux's default frame (the middle of the video) |
| Animated poster | yes | the editor's clip as animated WebP (`animated.webp?start=&end=`, up to 10 s), signed into the `g` token for private videos |
| Image poster | yes | shown by Mux Player through its `poster` parameter |
| Seek previews | yes | Mux's `storyboard.vtt` (sprite tiles), with a storyboard token for private videos |
| Captions upload | yes | WebVTT, fetched by Mux from a signed URL on your server |
| Alternate audio tracks | yes | added from a URL with a language tag (`POST …/tracks`, `type: audio`), renamed (`PATCH …/tracks/{id}`), deleted. The video's own (primary) audio stays the default and isn't listed. See [Audio tracks](../audio-tracks.md) |
| Generated captions | yes | en, es, it, pt, de, fr, auto (stable); pl, ru, nl, ca, tr, sv, uk, no, fi, sk, el, cs, hr, da, ro, bg (beta) |
| Downloads | yes, per video | static renditions `highest.mp4` (MP4) and `audio.m4a` (audio); assets on the deprecated `mp4_support` are shown but not changed ([below](#assets-on-the-deprecated-mp4_support)) |
| DASH | no | `source.dash` is not set |
| Watermarks | yes, per video | the plugin's [watermarks](../watermarks.md) as an `overlay_settings` input (percent margins, width and opacity) on each new asset; no reusable profiles |
| Webhooks | yes | `Mux-Signature` HMAC, deduplicated by event id |
| Adopt an existing environment | yes | cursor-paginated `GET /video/v1/assets`; `creator` matches `meta.creator_id` |
| Viewing stats | yes | Mux Data: views, playing time, unique viewers, countries, retention; by day or hour; 100 days. Needs a token with **Mux Data** read access and a Mux Data SDK in the player ([below](#viewing-stats)) |

The plugin's capability object is exported as `MUX_CAPABILITIES`.

## How it works

### Uploads become assets in two steps

A Mux direct upload is not an asset yet. The plugin creates the upload (`POST /video/v1/uploads`) with the title and uploading user in `new_asset_settings.meta`, the document's `meta` as JSON in `passthrough` (at most 255 characters) and the playback policy, then stores its id in the document's `uploadId`. The browser sends the file; Mux then creates the asset.

The document learns its `assetId` and `playbackId` in whichever way comes first:

- the `video.upload.asset_created` webhook,
- any `video.asset.*` webhook, which carries the asset's `upload_id`,
- a sync (`POST /api/videos/:id/sync`, the admin's polling, or `syncPendingTask`), which reads `GET /video/v1/uploads/:id`.

An upload that is cancelled, times out or fails sets the document to `error` (`upload_cancelled`, `upload_timed_out`, or Mux's error type). Replacing a video before its upload finished, or deleting its document, cancels the pending upload.

Webhooks only say *which* asset changed: the plugin then reads the asset from the API. Mux can deliver events more than once and out of order, so the payload's own state is never used, and repeated event ids are dropped.

### Signed playback

Signed playback is one setting for all videos: `muxVideo({ signedPlayback: true, signingKey })` (or `MUX_SIGNED_PLAYBACK=true`). New videos get a playback id with that policy.

Mux decides public or signed per *playback id*, not per asset, and a playback id's policy can't change. When you change the setting, each existing video is updated when it next syncs (or all at once with `getVideo(payload).applySigning()`): it gets a playback id with the new policy, and the old one is deleted. The document's `playbackId` follows. Old URLs stop working right away: that's the point.

Signed playback ids need a token per kind of request. `playback()` signs four RS256 JWTs with your signing key (`node:crypto`, no JWT library):

| Audience (`aud`) | Used for | Where |
| --- | --- | --- |
| `v` | HLS stream, its captions, `highest.mp4` | `stream.mux.com/{id}.m3u8?token=` |
| `t` | poster | `image.mux.com/{id}/thumbnail.jpg?token=` |
| `g` | animated preview | `image.mux.com/{id}/animated.gif?token=` |
| `s` | timeline previews | `storyboard-token` of the iframe player |

Poster and animated-preview options (`playback.thumbnail`, `playback.animated`) go *inside* the `t` and `g` tokens, as Mux requires; for public videos they're query parameters. The iframe URL is `player.mux.com/{id}?playback-token=…&thumbnail-token=…&storyboard-token=…`. Tokens last as long as `playback.expiresIn`, extended by `playback.coverDuration` to outlast the video.

Mux has no API that creates tokens, so **without `signingKey`, signed videos get no playback URLs** (`urls: null`), on reads and from the playback endpoint alike.

### Captions

Mux adds subtitle tracks from a URL (`POST /video/v1/assets/:id/tracks`). When an editor uploads a `.vtt` file, the plugin stores it in Payload's key-value store (`payload.kv`) and passes Mux a URL like

```text
https://cms.example.com/api/videos/caption-source/3f9c…e1.vtt?expires=1764770000&sig=…
```

It's signed with your `PAYLOAD_SECRET` (HMAC-SHA256), works without a session for one hour, and is served by the plugin's `GET /api/videos/caption-source/:file` endpoint. Expired files are removed from the store the next time a caption is uploaded. Your server must be reachable from the internet for this, so caption uploads don't work from `localhost` against real Mux (they do against the fake). Uploading a language again replaces its track.

Generated captions use `POST /video/v1/assets/:id/tracks/:audioTrackId/generate-subtitles` on the asset's primary audio track. Mux recommends them only in the language spoken in the video.

### Downloads

*MP4* creates the `highest` static rendition and *Audio* the `audio-only` one. They take longer than the stream. Once ready, `playback.urls.downloadMp4` points at `stream.mux.com/{id}/highest.mp4` (signed with the `v` token for private videos). Add `?download=name` to make browsers save it.

#### Assets on the deprecated `mp4_support`

Assets created by an older integration (for example ones brought in with `adoptExisting()`) may make their MP4s with Mux's deprecated [`mp4_support`](https://www.mux.com/docs/guides/enable-static-mp4-renditions#migrate-from-the-deprecated-mp4_support-parameter) instead of static renditions. Mux doesn't allow the two on one asset. For these assets the plugin:

- shows their files as downloads: *MP4* is `capped-1080p.mp4` (or the best of `high.mp4`, `medium.mp4`, `low.mp4` for `standard`), *Audio* is `audio.m4a`. Their state comes from the asset's single `static_renditions.status`, since these files have no status of their own; `playback.urls.downloadMp4` points at the legacy file.
- refuses to create or remove downloads with a `409` that explains why. The plugin doesn't switch the asset over itself, because that deletes the MP4s, whose URLs may be in use elsewhere. To manage the asset's downloads here, set `mp4_support` to `none` (`PUT /video/v1/assets/{id}/mp4-support` with `{"mp4_support":"none"}`), then enable the downloads again.

### Player options

`videoIframeSrc()` maps the player options to [player.mux.com](https://player.mux.com/reference.md) parameters: `autoplay`, `muted` (always with autoplay), `loop`, `controls=false`, `start-time` (seconds), `preload` and `poster`. player.mux.com has no parameter for a default caption track, so `defaultTextTrack` is ignored. player.mux.com plays embeds with Video.js; `?player=mux-player` keeps the older Mux Player.

## Viewing stats

`stats()` and `GET /api/videos/:id/stats` ([Viewing stats](../stats.md)) read [Mux Data](https://www.mux.com/docs/guides/data):

| Metric | From | Notes |
| --- | --- | --- |
| `views` | `views` (timeseries) | views *started* in each bucket (Mux counts engagement by view start) |
| `watchTimeSeconds` | `playing_time` (timeseries, sum) | Mux's *Playing Time*: time the video was actually playing, without startup, rebuffering, seeking or pauses. Mux reports milliseconds; the plugin converts to seconds |
| `uniqueViewers` | `unique_viewers` (overall) | distinct Mux Data viewer ids (one per browser or device unless your player sets `viewer_user_id`); totals only, since unique viewers don't add up across buckets |
| `countries` | `views` broken down by `country` | views and playing time (`total_playing_time`) per country, most viewed first |
| `retention` | the [engagement heatmap](https://www.mux.com/docs/guides/engagement-hotspots-and-heatmaps) (beta) | Mux's engagement per evenly spaced slice of the video (10 to 1000 slices); left out when Mux has none (too few completed views, or the beta isn't available) |

Library totals are the same metrics without the asset filter, and without retention. A video's stats take five `GET /data/v1/…` requests, two at a time (Mux allows about 5 requests a second; `429`s are retried), and are cached for `stats.cacheSeconds`.

**History:** Mux Data keeps 100 days; longer ranges are shortened (`clamped: true`). Mux snaps ranges to its buckets, so ranges are whole UTC days or hours.

**Views only exist when the player reports them.** Mux Data counts what a [Mux Data SDK](https://www.mux.com/docs/guides/track-your-video-performance) in the player sends, not what Mux delivers. [Mux Player](https://www.mux.com/docs/guides/mux-player-web) and the player.mux.com iframe the plugin embeds have it built in (`disable-mux-data` turns it off). If you play the HLS URL with hls.js or a native `<video>`, start [`mux-embed`](https://www.mux.com/docs/guides/monitor-hls-js) with `monitorMuxData` ([below](#your-own-player-with-mux-data)); for Video.js and other players, use Mux's SDK for that player. Otherwise those plays are not counted. Retention needs a recent SDK version ([the list](https://www.mux.com/docs/guides/engagement-hotspots-and-heatmaps#sdk-version-requirements)).

**Token permission:** the access token needs **Mux Data** read access as well as Mux Video. Mux can't add permissions to an existing token: create a new one in *Settings → Access Tokens* with both, and replace `MUX_TOKEN_ID` and `MUX_TOKEN_SECRET`. Without it, Mux answers `401`/`403` and the stats endpoint answers `502` with a message saying so.

### Your own player with Mux Data

`monitorMuxData` from `payload-video-streaming/react` starts [`mux-embed`](https://www.mux.com/docs/guides/monitor-hls-js) on a `<video>` element, played natively or with hls.js, and returns a function that stops it. The plugin doesn't depend on `mux-embed`: install it (`npm install mux-embed`) and pass it in, so apps that don't use it never bundle it.

```tsx
import mux from 'mux-embed'
import { monitorMuxData } from 'payload-video-streaming/react'

// in your player's effect, after hls.attachMedia(video):
const stop = monitorMuxData(mux, video, source, { hls, Hls, playerName: 'Site player' })
return () => { stop(); hls.destroy() }
```

It reports `video_id` (the Payload document id), `video_title`, `video_duration`, `player_name` and `player_init_time`; add more with `data` (`video_series`, `custom_1`…) and `viewerUserId` (anonymous ids only). The environment key comes from `data.envKey` (`MUX_DATA_ENV_KEY`) through `source.muxDataEnvKey`, or the `envKey` option. It is a public, browser-side key (Mux dashboard → Settings → Environments). Mux videos don't need it: Mux Data files their plays under the environment of their playback ID (checked live, below). Set one to report plays of Cloudflare or Bunny videos to your Mux Data environment. `muxDataMetadata(source, options)` returns the same metadata for other Mux Data SDKs. A complete player: [`examples/players/MuxDataHlsJsPlayer.tsx`](../../examples/players/MuxDataHlsJsPlayer.tsx).

## Limits

- Rate limits: `POST` requests about 1 per second sustained (burst 20), other requests about 5 per second (burst 100). The client retries `429` (and `5xx` on idempotent requests) with exponential backoff, honouring `Retry-After`, up to three times. Server uploads (`uploadFile()`) retry each chunk the same way on network errors, `429` and `5xx`, resending the same byte range (the upload URL is resumable); a chunk that still fails ends the upload with a `MuxError` naming the bytes.
- Upload URLs expire after `upload.timeoutSeconds` (default one hour).
- `passthrough` holds at most 255 characters, so a document's `meta` must fit in 255 characters of JSON. Titles are cut at 512 characters, `creator` at 128.
- The plugin keeps one playback id per policy and ignores DRM playback ids.

## Live verification

The integration was built from Mux's documentation and OpenAPI spec (read on 2026-12-03) and type-checked against `@mux/ts` 16.4. The live suite (`test/live/mux.test.ts`, 6 tests) passed against a real Mux environment on 2026-12-03, which confirmed:

- Chunked uploads: Mux answers each chunk with `308` and a `Range` header, and the uploader continues from it; the asset resolves from the upload id.
- Signed playback: switching swaps the playback id, the old public URLs stop working, and tokens are checked per audience (a thumbnail token is rejected for HLS).
- Static renditions are created and removed; caption tracks are added from a URL and deleted.
- Import by URL, sync to `ready` and delete, end to end through Payload.
- Posters and storyboards (2026-12-04, `test/live/posters.test.ts`): `animated.webp` clips by start and end, frames by `time`, `storyboard.vtt` with sprite tiles, and a `poster` parameter on the player URL.
- Webhooks (2026-12-04, `test/live/webhook-delivery-mux.test.ts`): a webhook registered in the dashboard, verified with its signing secret (`Mux-Signature`), moved a direct upload to `ready` through `video.upload.asset_created` and `video.asset.ready` alone, about 10 seconds after the upload.
- Watermarks (2026-12-05, `test/live/mux.test.ts`): a server upload with an overlay input in `new_asset_settings.inputs` (no video input, since the upload is the video) became a ready asset. Mux doesn't return inputs on the asset; the upload keeps them, with numbers normalized to six decimals (`"3.000000%"`).
- Orphan cleanup (2026-12-05, `test/live/orphans-mux.test.ts`): paging the environment's assets filtered by `meta.creator_id` found only the run's own videos; the dry run listed the unreferenced one and kept the tracked one; `dryRun: false` deleted it; a delete that failed when its document was deleted was retried by the next run. Mux's asset list can keep showing a deleted asset for a little while after `GET /assets/{id}` returns 404, so a run right after a delete may list it again (deleting it again is harmless).
- Viewing stats (2026-12-04, `npm run live:stats`): three ~35-second sessions in the Mux Player iframe (`player.mux.com`, which reports to Mux Data) showed up within minutes as 2 views, 2 unique viewers and 66 seconds of playing time, with the country and a 100-point retention heatmap. The third view wasn't in yet: Mux records a view about a minute after it ends.
- Mux Data from your own player (2026-12-05, `npm run live:stats -- mux --mux-embed`): three ~35-second sessions with hls.js and `mux-embed` 5.19, started like `monitorMuxData` does and **without an environment key**, showed up for the new asset in `stats()` within about two minutes as 2 views, 2 unique viewers and 64 seconds, with the country and the retention heatmap (the third view wasn't in yet). Mux Data attributes plays of Mux videos to their environment by playback ID.
- Alternate audio tracks (2026-12-05, `test/live/mux.test.ts`): `POST …/tracks` with `type: audio`, `language_code` and `name` creates a `preparing` track, ready within seconds for an MP3 on GitHub; the HLS manifest then lists it with its name and language and without `DEFAULT=YES` (the primary track, named `Default` with language `und` when none was given at upload, keeps it). Names must be unique (`400 Track name '…' is not unique`). `PATCH …/tracks/{id}` with `name` renames it, and the manifest showed the new name within two minutes. The primary audio track can't be deleted (`400 Can't delete a primary audio track`).
- Viewing stats (2026-12-04, read-only `GET /data/v1/…` calls with the library's token, last 30 and 100 days): the token had Mux Data access; `overall` answers `{ data: { value, total_views, total_playing_time, total_watch_time, global_value }, meta: { granularity, aggregation: 'view_start' }, timeframe }`, `timeseries` rows are `[ISO time, value, views]` with `null` for empty buckets, `breakdown` is a list of rows (`field`, `views`, `value`, `total_playing_time`, …), and the heatmap is `data.heatmap` (all zeros for an asset without views). Mux extends the end of a timeframe to the end of its bucket (so the plugin passes the second before `to`), and refuses timeframes older than 100 days (`invalid_timeframe`). The environment had no views, so the numbers were all zero.

Still unverified (the suite doesn't reach them):

| Item | What the plugin assumes | How the fake models it |
| --- | --- | --- |
| Maximum upload size and duration | size not documented, duration 12 hours; the plugin enforces neither | no limits |
| Resent chunks | bytes sent twice (a chunk resent after a pause, or retried after a failure) are ignored, as in Google Cloud Storage resumable uploads, which back Mux's upload URLs | ignores overlaps, rejects gaps with 400; `failUploadRequests()` simulates failed chunks |
| Clearing the poster time | `DELETE …/thumbnail-time` answers `204` and the asset no longer has `thumbnail_time` (per Mux's docs) | does exactly that; `PATCH` `thumbnail_time` is refused unless the asset is ready and the time is below its duration |
| `mp4_support` assets | `static_renditions.status` is the aggregate state and `files` (no `id` or `status`) appear once ready, per Mux's docs and `@mux/ts` | `setMp4Support()` produces such an asset; static renditions are refused on it |
| `PATCH` `meta` | replaces the whole object, so the plugin sends `creator_id`/`external_id` back with a new title | replaces it |
| Clearing `passthrough` | an empty string is accepted | accepted |
| Captions by URL | Mux fetches *our signed caption-source URL* soon after `POST …/tracks` (the live test used a public file, since it needs a public `serverURL`) | doesn't fetch; records the URL (`trackSources`) and marks the track ready after a delay |
| Webhook timestamps | rejected when more than `toleranceSeconds` in the past *or* future (Mux's SDK checks only the past) | signs with the current time |
| Upload `cors_origin` | the browser's `Origin` header is the right value | stored, not enforced |
| Stats with real views | `playing_time` sums are milliseconds (as `total_playing_time` and the subview `playing_time` unit), and `views` timeseries values are view counts; the heatmap's values are 0–1 (values above 1 are scaled to the peak) | `FAKE_MUX_DATA`: one view an hour per asset, 30 s each, US/US/GB; a 10-point heatmap |
| Stats without Mux Data permission | Mux answers `401` or `403` | `setDataAccess(false)`: `403` |
| Generated captions for `auto` | Mux picks the language; the track then has a real `language_code` | uses the audio track's language |
