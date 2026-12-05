# Bunny Stream

`payload-video-streaming/bunny` stores and plays videos from a [Bunny Stream](https://bunny.net/stream/) video library. Editors upload straight from the browser to Bunny with tus, and the plugin keeps each document in sync through webhooks or polling.

```ts
import { videoPlugin } from 'payload-video-streaming'
import { bunnyStream } from 'payload-video-streaming/bunny'

videoPlugin({
  providers: [
    bunnyStream({
      libraryId: process.env.BUNNY_STREAM_LIBRARY_ID!,
      apiKey: process.env.BUNNY_STREAM_API_KEY!,
      cdnHostname: process.env.BUNNY_STREAM_CDN_HOSTNAME!, // vz-12345678-abc.b-cdn.net
      // Only when the library has token authentication on:
      embedTokenKey: process.env.BUNNY_STREAM_TOKEN_KEY,
      cdnTokenKey: process.env.BUNNY_CDN_TOKEN_KEY,
      // Only to receive webhooks: the library's Read-Only API key
      webhookSecret: process.env.BUNNY_STREAM_WEBHOOK_SECRET,
    }),
  ],
})
```

`videoOptionsFromEnv()` sets this up automatically when `BUNNY_STREAM_LIBRARY_ID` is present. A full example is in [`examples/bunny/payload.config.ts`](../../examples/bunny/payload.config.ts).

Nothing Bunny-specific is installed in your app. The provider calls Bunny's REST API with `fetch` and signs with `node:crypto`. Bunny has no official JavaScript SDK. The plugin's types are generated from Bunny's OpenAPI spec at development time (`npm run generate:bunny-types`) and never ship in the package.

## Setting up the library

1. In the Bunny dashboard, open **Stream** and create a video library, or pick an existing one.
2. Open the library's **API** page and copy:
   - the **Video Library ID**, for `libraryId` / `BUNNY_STREAM_LIBRARY_ID`
   - the **API Key**, for `apiKey` / `BUNNY_STREAM_API_KEY`
   - the **CDN Hostname** (`vz-….b-cdn.net`), for `cdnHostname` / `BUNNY_STREAM_CDN_HOSTNAME`
   - the **Read-Only API Key**, for `webhookSecret` / `BUNNY_STREAM_WEBHOOK_SECRET` (only if you use webhooks)
3. Optional, for private videos: on the library's **Security** page, turn on **Embed view token authentication** and copy its key into `embedTokenKey` / `BUNNY_STREAM_TOKEN_KEY`. Turn on **CDN token authentication** for the library's pull zone too, and copy that key into `cdnTokenKey` / `BUNNY_CDN_TOKEN_KEY`. Bunny usually shows the same key for both. Set each one exactly when its setting is on (see [Signed playback](#signed-playback-is-library-wide)).
4. Optional, for MP4 downloads: on the library's **Encoding** page, turn on **MP4 fallback**. It applies to videos encoded after you turn it on.
5. Optional, for webhooks: on the library's **Webhooks** page (or **API** page, depending on the dashboard version), set the webhook URL to `https://<your site>/api/videos/webhook/bunny`. Replace `videos` with your collection slug, and `bunny` with the provider `id` if you changed it. Without webhooks, run the `syncPendingTask` job or call `POST /api/videos/sync-pending` on a schedule. The admin also polls while you watch a video process.

### Which key goes where

| Key | Where to find it | Option | Used for | Leaves the server? |
|---|---|---|---|---|
| Library API key | Library → API | `apiKey` | Every API call; signing tus uploads | Never. Browsers get a SHA256 signature, not the key |
| Read-Only API key | Library → API | `webhookSecret` | Verifying webhook signatures | Never |
| Embed token key | Library → Security | `embedTokenKey` | Signing the iframe player URL | Never. Only the token does |
| CDN token key | Library → Security (pull zone token authentication) | `cdnTokenKey` | Signing HLS, thumbnails, previews and MP4 files | Never. Only the token does |
| Account API key | Account settings | (not used) | The plugin runs with the library key only | n/a |

## Environment variables

| Variable | Option |
|---|---|
| `BUNNY_STREAM_LIBRARY_ID` | `libraryId` (required) |
| `BUNNY_STREAM_API_KEY` | `apiKey` (required) |
| `BUNNY_STREAM_CDN_HOSTNAME` | `cdnHostname` (required) |
| `BUNNY_STREAM_TOKEN_KEY` | `embedTokenKey` |
| `BUNNY_CDN_TOKEN_KEY` | `cdnTokenKey` |
| `BUNNY_STREAM_WEBHOOK_SECRET` | `webhookSecret` (the Read-Only API key) |
| `BUNNY_STREAM_COLLECTION_ID` | `collectionId` (put new videos in this Bunny collection) |
| `BUNNY_STREAM_API_BASE_URL` | `apiBaseUrl` (tests and proxies) |

## Options

| Option | Default | Notes |
|---|---|---|
| `libraryId`, `apiKey`, `cdnHostname` | required | `cdnHostname` also accepts a full URL, e.g. a custom hostname |
| `embedTokenKey`, `cdnTokenKey` | none | Turn signing on; see below |
| `webhookSecret` (or `webhook.secret`) | none | Without it the webhook endpoint answers 404 |
| `webhook.toleranceSeconds` | `21600` (6 h) | Rejects notifications whose `Timestamp` is older. Bunny retries for about 4 hours. `0` disables the check |
| `collectionId` | none | New uploads, imports and `adoptExisting()` use this Bunny collection |
| `playback.iframe` | `{ autoplay: false }` | Bunny player options: `autoplay`, `muted`, `loop`, `preload`, `playsinline`, `captions`, `startTime`, `responsive` |
| `playback.tokenCountries` | none | Restrict signed CDN URLs to these countries (`US,CA`) |
| `playback.ignoreTokenParams` | `true` | Sign CDN URLs with `token_ignore_params=true`, so query parameters that players add (CMCD, analytics, cache busting) don't make Bunny answer 403. See [Signed playback](#signed-playback-is-library-wide) |
| `upload.tusSignatureTtlSeconds` | `86400` | How long a browser's upload signature is valid. Bunny requires at least an hour |
| `upload.tusChunkSize` | none | Send the file in chunks of this many bytes |
| `apiBaseUrl`, `embedBaseUrl`, `upload.tusEndpoint` | Bunny's | For tests and proxies |
| `id`, `label` | `bunny`, `Bunny Stream` | Set `id` to configure two libraries side by side |

## What works on Bunny

| Feature | Bunny | Notes |
|---|---|---|
| Browser upload | tus, straight to `video.bunnycdn.com/tusupload` | The server creates the video and signs the upload. Pause, resume and cancel work |
| Import from URL | yes | Bunny fetches the file |
| Server upload (`uploadFile`) | yes | One `PUT` of the whole file |
| Replace a video | yes | A new Bunny video is uploaded; the old one is deleted once the new one is ready |
| Encoding progress | yes | `progress` follows Bunny's `encodeProgress` |
| HLS | yes | `https://{cdn}/{guid}/playlist.m3u8` |
| DASH | no | `source.dash` is not set |
| Iframe player | yes | `player.mediadelivery.net/embed/{libraryId}/{guid}`; `autoplay` is always sent |
| Poster frame | one of 5 | Editors choose one of Bunny's generated thumbnails (`thumbnail_1.jpg` … `thumbnail_5.jpg`). Bunny copies it to a new, uniquely named file (`thumbnail_<hash>.jpg`, so CDN caches never serve a stale poster), and playback follows it. A frame time (`upload.thumbnailTime`) applies only when a video is created |
| Animated poster | Bunny's own | `preview.webp`, made by Bunny; its range can't be chosen |
| Image poster | yes | Set as the video's thumbnail. Bunny downloads the image, so it must be at a public URL. Private or local URLs (e.g. in development) keep Bunny's previous thumbnail, and a warning is logged; the plugin's own URLs still use the image |
| Seek previews | generated | A WebVTT track the plugin writes over Bunny's seek sprites (`seek/_0.jpg`, `seek/_1.jpg`…), served at a signed URL like Cloudflare's. See [Seek previews](#seek-previews) |
| Signed playback | optional, per library | Bunny's embed and CDN token authentication, off unless you turn it on; `signedPlayback` (`BUNNY_STREAM_SIGNED_PLAYBACK`) matches it, on by default when a token key is set. See below. The admin shows it read-only |
| Allowed origins | per library | Use the library's allowed referrers in Bunny. The per-video field is hidden |
| Captions upload | yes | WebVTT (or SRT), sent base64-encoded |
| Extra audio tracks | no | Bunny has no per-video audio track API. With the library's **Multi-audio track support** on, Bunny plays the audio streams of the uploaded file. See [Audio tracks](../audio-tracks.md) |
| AI captions | yes | Bunny transcription, ISO 639-1 target languages. The track is named `<lang>-auto` |
| Downloads | per library | MP4 fallback (`play_720p.mp4`…). Playback includes `downloadMp4` when the video has one. The admin shows "managed in your library settings" |
| Watermarks | per library | Bunny's watermark is a library setting (your library → Encoding) for every video encoded afterwards. The plugin has no per-video watermark for Bunny and never changes library settings; the uploader shows no watermark choice. See [Watermarks](../watermarks.md) |
| Webhooks | yes | Optional; see below |
| `adoptExisting()` | yes | Pages through the library, 1000 videos per request. `creator` filters by the creator meta tag the plugin writes |
| Metadata | meta tags | `meta` is stored as Bunny meta tags, plus a `creator` tag |
| Viewing stats | yes | Views, watch time, countries and the heatmap, by day or hour, a year back. See [Viewing stats](#viewing-stats) |

## Signed playback is library-wide

Bunny has no per-video "private" switch. Token authentication is turned on for a whole library (embed view tokens) and its pull zone (CDN tokens). So in this plugin:

- **Whether URLs are signed follows your configuration**, not the document. With `embedTokenKey` the iframe URL gets `?token=&expires=` (hex SHA256 of key + video id + expiry). With `cdnTokenKey` every CDN URL gets an `HS256-…` token scoped to the video's directory (`token_path=/{guid}/`). HLS uses the path form (`/bcdn_token=…&expires=…&token_path=…/{guid}/playlist.m3u8`), so the player's requests for renditions and segments carry the token too.
- **Players may add query parameters.** hls.js (with CMCD), Video.js, Vidstack and analytics or cache-busting code can append their own parameters to playlist, segment and image requests. Bunny checks every query parameter against the token unless it was signed with `token_ignore_params=true`, so the plugin signs that by default (`playback.ignoreTokenParams`). It applies to every CDN URL of the video, because they share one token, which is still scoped to the video's directory and expiry. Set it to `false` to have the CDN reject any parameter you didn't sign.
- **`signedPlayback` matches the library.** Like every provider, Bunny has one signing setting for all its videos: `bunnyStream({ signedPlayback })`, on by default when a token key is set. Turning it on without a key fails at startup.
- **The document's `signedPlayback` field mirrors it**, and editors can't change it. The admin explains this next to the player.
- **Turn on both kinds of token authentication.** The player uses the embed view token and HLS, thumbnails and files use the CDN token. When `signedPlayback` is on but the CDN doesn't enforce token authentication, signed playlist URLs answer `404`: the token sits in the path (`/bcdn_token=…/<video>/playlist.m3u8`, so segments inherit it), and a CDN that doesn't read tokens looks for that path as a file. Check that an unsigned `https://<cdn host>/<video id>/playlist.m3u8` answers `403` (send a `Referer` if "Block direct URL file access" is on).
- **Readers without playback access get no URLs** when the library signs (`access.playback`), just as with per-video signing elsewhere.
- **Tokens last as long as other providers' tokens**: `playback.expiresIn`, extended to cover the video's duration (`playback.coverDuration`).
- **Turning token authentication on in Bunny without setting the keys** breaks playback for every video. Set the keys first, deploy, then switch it on in Bunny. To turn it off, do it the other way round.

Signing happens on your server only. The frontend receives ready-to-use URLs and never sees a key.

## Seek previews

Bunny makes seek sprites for its own player's timeline: `https://{cdn}/{guid}/seek/_0.jpg`, `_1.jpg`… The plugin turns them into a standard WebVTT thumbnails track, so any player can show them (see [Seek previews](../rendering.md#seek-previews-storyboards)). `playback.urls.storyboard` points at that track, served by the plugin at a signed, expiring URL (`/api/videos/storyboard/{id}.vtt`) like Cloudflare's.

- **Layout** (as documented by Bunny and measured on a real library): sheets 1800 px wide of 6×6 tiles; tiles are 300 px wide and as high as the video's aspect ratio gives, rounded down (168 px for 16:9, 225 for 4:3, 533 for 9:16). Frame *k* shows the video at *k* × 2 s (*k* × 1 s for videos under 10 s), so sheet *n* covers 72 s. The number of frames is the video's `thumbnailCount`. A sheet is always six rows high, even when it holds fewer frames.
- **Signed playback:** the sprites sit in the video's directory, so the tiles carry the same directory token as the thumbnail.
- The track uses the video's stored width and height (16:9 when they're unknown) and duration, so it's available once the video is ready.

## Webhooks

Set the library's Webhook URL (Stream → your library → API) to `https://your-site.com/api/videos/webhook/bunny`, and the library's Read-Only API key as `BUNNY_STREAM_WEBHOOK_SECRET`. `npx payload-video-streaming webhooks --url https://your-site.com` prints the steps, and `--check` tests the deployed endpoint (see [Webhooks](../webhooks.md)).

Bunny sends `{ VideoLibraryId, VideoGuid, Status, EventId, Timestamp }` with an `X-BunnyStream-Signature` header: the lowercase hex HMAC-SHA256 of the raw body, keyed with the library's **Read-Only API key**. Bunny sends no timestamp header, so the plugin:

- verifies the signature (and the `v1` / `hmac-sha256` headers),
- ignores notifications for other libraries and for live streams,
- rejects notifications whose `Timestamp` is older than `webhook.toleranceSeconds`,
- drops repeated deliveries by `EventId`,
- and then **reads the video's current state from the API** instead of trusting the event's status. Retries and out-of-order deliveries can't move a document backwards.

Bunny's webhook `Status` numbers differ from the API's `status` numbers. Both tables are exported (`BUNNY_API_STATUS_MAP`, `BUNNY_WEBHOOK_STATUS_MAP`):

| Neutral | API `status` | Webhook `Status` |
|---|---|---|
| waiting | 0 Created | 6 PresignedUploadStarted |
| queued | 1 Uploaded | 0 Queued, 7 PresignedUploadFinished |
| processing | 2 Processing, 3 Transcoding, 7 JitSegmenting, 8 JitPlaylistsCreated | 1 Processing, 2 Encoding |
| ready | 4 Finished | 3 Finished, 4 ResolutionFinished |
| error | 5 Error, 6 UploadFailed | 5 Failed, 8 PresignedUploadFailed |
| (no change) | | 9–13 captions and AI metadata, 32 VideoDeleted, 33 SmartGenerationFailed |

Errors come from the video's last error-level transcoding message: `error.code` is its issue code name (e.g. `VideoExceededMaxDuration`) and `error.message` its text.

## Limits and behaviour to know

- **No published rate limits.** The client retries `429` and `5xx` responses with exponential backoff, honouring `Retry-After`. Network errors are retried only for idempotent requests.
- **Imports.** Bunny's documented `POST /videos/fetch` response has no video id, but in practice it returns one (`{ "id": "…", "success": true }`, seen 2026-12-03), and the plugin uses it (`id`, `guid` or `videoId`). If a response ever lacks it, the plugin falls back to a unique temporary title, finds the video by searching the library, then renames it.
- **Imported videos** are reported as `queued` right after the import, while Bunny fetches the file.
- **AI captions** are listed as `processing` from the moment you request them until Bunny reports the track. That "pending" state lives in the server process's memory: after a restart, the track appears once Bunny has it.
- **MP4 fallback** files exist only for videos encoded after the library setting was turned on. `downloadMp4` points at the highest of 1080p, 720p, 480p, 360p or 240p that the video has.
- **Uploads expire.** Bunny drops incomplete tus uploads after about 48 hours of inactivity. Documents left `waiting` are marked `error` (`notFound`) by `syncPending` once Bunny deletes the video.

- **Encoding queue.** On the standard encoding tier, new videos can wait at status `2` (processing) with `encodeProgress: 0` for a long time. On a new library (2026-12-03), uploads and URL imports, including a plain upload through Bunny's API with no plugin involved, sat there for over 15 minutes. With **Premium encoding** turned on for the library, the same files were ready in under a minute. The document stays `processing` meanwhile, and `syncPending` and webhooks pick up the change whenever it comes.
- **Block direct URL file access.** With this library security setting on, the CDN answers `403` to requests that carry no `Referer`: HLS playlists, thumbnails, previews and MP4 files. The iframe player isn't affected. Any `Referer` passes, so players on web pages work. Server-side fetches, native apps and pages served with `referrer-policy: no-referrer` don't. Turn the setting off for those, or protect videos with token authentication instead.

## Player

Leaving `player` out renders Bunny's player (`player.mediadelivery.net/embed/{library}/{video}`) with the block's options mapped to its parameters: `autoplay` (always sent, since Bunny's player otherwise autoplays), `muted`, `loop`, `t`, `preload` and `captions`. To drive the player from your page (play, pause, seek, events such as `ended` and `timeupdate`), use [`examples/players/BunnyPlayer.tsx`](../../examples/players/BunnyPlayer.tsx). [`examples/frontend/bunny-player`](../../examples/frontend/bunny-player/page.tsx) shows a page with play, pause and seek buttons and the playback position. Bunny's player implements [player.js](https://github.com/embedly/player.js), which was checked against a real library (`ready`, `play`, `pause`, `timeupdate` and `getCurrentTime`). Any HLS player also works with `source.hls`; see [examples/players](../../examples/players/README.md#bunny-stream-players).

## Viewing stats

`getVideo(payload).stats(id)` and `GET /api/videos/:id/stats` (see [Viewing stats](../stats.md)) read Bunny's statistics API (`GET /library/{id}/statistics`, with `videoGuid` for one video) and the video's heatmap (`GET /library/{id}/videos/{guid}/heatmap`). Library totals (`libraryStats()`, `GET /api/videos/stats/library`) use the same endpoint without `videoGuid`. Both use the library API key the plugin already has: no extra setup.

| Metric | At Bunny |
|---|---|
| `views` | Playback starts, counted once per viewer session per video, with spam and bot filtering (Bunny's definition) |
| `watchTimeSeconds` | Time spent watching; rewatches and repeat visits add to it. Bunny doesn't document the unit: it is **seconds**, checked against a real library (Bunny's player reported `TimeWatched: 5` after five seconds, and the statistics showed 5 per session) |
| `countries` | ISO 3166-1 alpha-2 keys (`"JP"`), from IP geolocation at playback start. Unknown locations are left out |
| `retention` | Bunny's heatmap: segment intensities from the start of the video, normalised so the most-watched segment is `1` (Bunny: 100). That is relative to the peak, not to the number of viewers who started; usually the peak is the start. It covers all time, not the requested range, and is left out when Bunny has none (the library's heatmap is off, or there is too little data) |
| `uniqueViewers` | Not reported |

- **History:** one year. Bunny moves earlier starts to a year ago and rejects ranges that end before then (`400 Cannot request statistics older than 1 year.`); the plugin clamps first (`historyDays: 365`).
- **Granularity:** day or hour, in UTC. Bunny answers in whole UTC days (`dateTo` is an inclusive day, even for hourly data), so the plugin asks for the days the range touches and keeps only the buckets inside it. `countries` cover those whole days.
- **Which players count:** Bunny's docs don't say. Bunny's player reports playback itself (`POST video.bunnycdn.com/.metrics/track-session`), and in a test (2026-12-04), a video played for minutes with hls.js straight from the CDN (`playlist.m3u8`) recorded no views, while the same file in Bunny's player did. Expect stats only for playback in Bunny's player (the default when `player` is left out).
- **Watch time comes from the player's reports.** In the test, sessions whose last report was cut short (the tab closed) kept only what had been reported (5 s from the first report).
- **Freshness:** views appeared within minutes in the test. Bunny documents no delay. The plugin caches results for `stats.cacheSeconds`.
- The video's own `views` and `totalWatchTime` fields (in the video object) stayed `0` while the statistics API counted views; the plugin doesn't use them.

## Testing without an account

`payload-video-streaming/testing` includes `FakeBunnyStream`, an in-process fake of the Stream API, the tus endpoint (it checks the signature headers), the library CDN and the embed player. It enforces embed and CDN tokens when `library.tokenAuth` is on, serves the shared HLS fixture (`hlsFixtureDir`), moves uploads through Bunny's statuses with `encodeProgress`, sends webhooks with Bunny's real headers to `library.webhookUrl`, and serves statistics and heatmaps: every finished video gets one view and `FAKE_BUNNY_WATCH_SECONDS` (30) of watch time per hour, two thirds from the US and a third from Germany, and a ten-segment heatmap unless `library.heatmap` is off.

```bash
npx payload-video-streaming fake --provider bunny     # standalone fake
VIDEO_PROVIDER=bunny npm run dev                      # dev app against it
TEST_PROVIDER=bunny npm run test:int                  # provider-neutral suites against it
VIDEO_PROVIDER=bunny npm run test:e2e                 # admin and frontend E2E against it
```

The live suite (`test/live/bunny.test.ts`) runs when `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY` and `BUNNY_STREAM_CDN_HOSTNAME` are set. It titles every video `payload-video-streaming live: …` and deletes them afterwards; `npm run cleanup:live:bunny` is a safety net.

## Live verification

The live suite (`test/live/bunny.test.ts`, 7 tests) passed against a real library on 2026-12-03, as did the admin and frontend E2E suite run against it (`E2E_REAL_PROVIDER=1 VIDEO_PROVIDER=bunny npm run test:e2e`). That confirmed:

- Viewing stats (2026-12-04, `npm run live:stats`): three ~35-second sessions in Bunny's embed player showed up within minutes as 3 views and 28 seconds of watch time (the player reports less than the time played), with the country and the heatmap as retention. hls.js playing the CDN playlist directly recorded no views in an earlier test.
- tus uploads with the server-signed headers (`AuthorizationSignature`, `AuthorizationExpire`, `VideoId`, `LibraryId`), and the `creator` meta tag.
- `POST /videos/fetch` returns the new video's `id` (the plugin uses it), and imports encode like uploads.
- Title and meta tag updates; caption upload, listing and deletion; listing the library page by page; deleting videos.
- CDN URLs on the `vz-<id>-<suffix>.b-cdn.net` hostname: `playlist.m3u8`, `thumbnail.jpg`, `preview.webp` and MP4 fallback files named `play_<height>p.mp4` (only the heights the source reaches: a 240p source has `play_240p.mp4` only).
- The embed player at `player.mediadelivery.net` and its player.js API.
- `dateUploaded` comes without a time zone (`2026-12-03T14:14:59.718`) and is UTC.
- The encoding queue and "Block direct URL file access" behaviour described under [Limits](#limits-and-behaviour-to-know).
- Posters (2026-12-04, `test/live/posters.test.ts`): choosing a generated thumbnail (Bunny copies it to `thumbnail_<hash>.jpg` with the same image), setting a public image as the thumbnail, and `preview.webp`/`preview.gif`.
- Seek sprites (2026-12-04, by hand): for 150 s 1280×720, 6 s 640×480 and 25 s 360×640 videos, the sheets measured 1800×1008 (×3), 1800×1350 and 1800×3198; frame *k* showed second 2*k* (*k* under 10 s); the frame count equalled `thumbnailCount`; every tile of the generated track fell inside its sheet. The CDN needs a `Referer` with "Block direct URL file access" on, as for other files.
- Viewing stats (2026-12-04, by hand, two short test videos deleted afterwards): the response shape (`viewsChart` and `watchTimeChart` keyed by bucket start such as `2026-12-04T00:00:00Z`, `countryViewCounts` and `countryWatchTime` keyed by alpha-2 code, `engagementScore` `-1` without enough data), watch time in seconds, `dateTo` as an inclusive day, the one-year limit, `404` for an unknown `videoGuid`, heatmaps (`{"heatmap":{"0":100}}` for a 4 s video, `{"heatmap":{}}` without views), and no views from hls.js playing the CDN playlist.
- Webhooks (2026-12-04, `test/live/webhook-delivery-bunny.test.ts`): with the library's Webhook URL set, notifications signed with the **Read-Only API key** (`X-BunnyStream-Signature`, `v1`, `hmac-sha256`) verified, and moved a tus upload to `ready` alone.
- Embed view token (2026-12-05, `test/live/bunny.test.ts`, with the library's embed view token authentication on): the player at `player.mediadelivery.net` loads with the plugin's `?token=&expires=` (hex SHA256 of key + video id + expiry) and answers `403` without a token, with an expired one and with a tampered one.
- CDN token authentication (2026-12-05, `test/live/bunny.test.ts`, with the pull zone's token authentication on): the plugin's advanced token (`HS256-`, `token_path` set to the video's directory, in the path as `/bcdn_token=…/<video>/playlist.m3u8`) opens the playlist, the rendition playlists and the segments they reference by relative URL, and the thumbnail (as query parameters). Unsigned and expired URLs answer `403`. With `token_ignore_params=true` (the default), a segment with an added `CMCD` parameter still loads; with `ignoreTokenParams: false`, an added parameter gets `403`. While the pull zone had token authentication off, unsigned URLs loaded and the path-signed playlists answered `404`.
- Orphan cleanup (2026-12-05, `test/live/orphans-bunny.test.ts`): paging the library filtered by the `creator` meta tag found only the run's own videos; the dry run listed the unreferenced one with its creation date, size and duration and kept the tracked one; `dryRun: false` deleted it; a delete that failed when its document was deleted was retried by the next run. The video list can take a few seconds to include a video just imported with `/videos/fetch` (the grace period covers it).

Still unverified:

| Item | What the plugin assumes | How the fake models it |
|---|---|---|
| Webhook signing key after a reset | Verified: the Read-Only API key signs webhooks. A `resetWebhookSigningSecret` endpoint suggests a separate secret may replace it; `webhook.secret` takes either | Signs with whatever `webhookOptions(secret)` set, by default its read-only key |
| Replacing a file with a second `PUT` | Not relied on: replace uploads a new video | Rejects a second `PUT` with 400 |
| Moving the poster after creation | Not possible (only `thumbnail_1..5.jpg` or an image URL) | Accepts `thumbnailUrl=thumbnail_N.jpg` |
| AI caption language tags | `<lang>-auto` (from the player's `captions` parameter docs) | Creates `<lang>-auto` tracks |
| Player `t` format | `<seconds>s` (docs list `30s`, `1h20m45s`, `hh:mm:ss` and plain seconds) | Echoes parameters; doesn't play |
| Player `responsive` parameter | Supported (appears in Bunny's examples, not in its parameter table); only sent when you set it | Ignored |
| Rate limits | None published; 429 and 5xx are retried | No rate limiting |
