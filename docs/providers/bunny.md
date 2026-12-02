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
3. Optional, for private videos: on the library's **Security** page, turn on **Embed view token authentication** and copy its key into `embedTokenKey` / `BUNNY_STREAM_TOKEN_KEY`. Turn on **CDN token authentication** for the library's pull zone too, and copy that key into `cdnTokenKey` / `BUNNY_CDN_TOKEN_KEY`. Set each key exactly when its setting is on (see [Signed playback](#signed-playback-is-library-wide)).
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
| Poster and animated preview | yes | `thumbnail.jpg`, `preview.webp` |
| Poster position (`thumbnailTime`) | at upload only | Sent when the video is created. Bunny has no API to move it afterwards, so the field is hidden on Bunny videos |
| Signed playback | per library | See below. The admin shows the library's state read-only |
| Allowed origins | per library | Use the library's allowed referrers in Bunny. The per-video field is hidden |
| Captions upload | yes | WebVTT (or SRT), sent base64-encoded |
| AI captions | yes | Bunny transcription, ISO 639-1 target languages. The track is named `<lang>-auto` |
| Downloads | per library | MP4 fallback (`play_720p.mp4`…). Playback includes `downloadMp4` when the video has one. The admin shows "managed in your library settings" |
| Webhooks | yes | Optional; see below |
| `adoptExisting()` | yes | Pages through the library, 1000 videos per request. `creator` filters by the creator meta tag the plugin writes |
| Metadata | meta tags | `meta` is stored as Bunny meta tags, plus a `creator` tag |

## Signed playback is library-wide

Bunny has no per-video "private" switch. Token authentication is turned on for a whole library (embed view tokens) and its pull zone (CDN tokens). So in this plugin:

- **Whether URLs are signed follows your configuration**, not the document. With `embedTokenKey` the iframe URL gets `?token=&expires=` (hex SHA256 of key + video id + expiry). With `cdnTokenKey` every CDN URL gets an `HS256-…` token scoped to the video's directory (`token_path=/{guid}/`). HLS uses the path form (`/bcdn_token=…&expires=…&token_path=…/{guid}/playlist.m3u8`), so the player's requests for renditions and segments carry the token too.
- **The document's `signedPlayback` field mirrors the library** whenever it syncs, and editors can't change it. The admin explains this next to the player.
- **Readers without playback access get no URLs** when the library signs (`access.playback`), just as with per-video signing elsewhere.
- **Tokens last as long as other providers' tokens**: `playback.expiresIn`, extended to cover the video's duration (`playback.coverDuration`).
- **Turning token authentication on in Bunny without setting the keys** breaks playback for every video. Set the keys first, deploy, then switch it on in Bunny. To turn it off, do it the other way round.

Signing happens on your server only. The frontend receives ready-to-use URLs and never sees a key.

## Webhooks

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
- **Imports.** Bunny's documented `POST /videos/fetch` response doesn't include the new video's id. The plugin titles the import with a unique temporary name, finds it by searching the library, then renames it. If Bunny returns an id (`id`, `guid` or `videoId`), that is used directly.
- **Imported videos** are reported as `queued` right after the import, while Bunny fetches the file.
- **AI captions** are listed as `processing` from the moment you request them until Bunny reports the track. That "pending" state lives in the server process's memory: after a restart, the track appears once Bunny has it.
- **MP4 fallback** files exist only for videos encoded after the library setting was turned on. `downloadMp4` points at the highest of 1080p, 720p, 480p, 360p or 240p that the video has.
- **Uploads expire.** Bunny drops incomplete tus uploads after about 48 hours of inactivity. Documents left `waiting` are marked `error` (`notFound`) by `syncPending` once Bunny deletes the video.

## Testing without an account

`payload-video-streaming/testing` includes `FakeBunnyStream`, an in-process fake of the Stream API, the tus endpoint (it checks the signature headers), the library CDN and the embed player. It enforces embed and CDN tokens when `library.tokenAuth` is on, serves the shared HLS fixture (`hlsFixtureDir`), moves uploads through Bunny's statuses with `encodeProgress`, and sends webhooks with Bunny's real headers to `library.webhookUrl`.

```bash
npx payload-video-streaming fake --provider bunny     # standalone fake
VIDEO_PROVIDER=bunny npm run dev                      # dev app against it
TEST_PROVIDER=bunny npm run test:int                  # provider-neutral suites against it
VIDEO_PROVIDER=bunny npm run test:e2e                 # admin and frontend E2E against it
```

The live suite (`test/live/bunny.test.ts`) runs when `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY` and `BUNNY_STREAM_CDN_HOSTNAME` are set. It titles every video `payload-video-streaming live: …` and deletes them afterwards; `npm run cleanup:live:bunny` is a safety net.

## Unverified items

These come from Bunny's docs and OpenAPI spec (read 2026-12-03) but haven't been confirmed against a real library yet (plan Phase 0). The fake models them as described; the live suite should confirm them.

| Item | What the plugin assumes | How the fake models it |
|---|---|---|
| Webhook signing key | The Read-Only API key (Bunny's docs). A `resetWebhookSigningSecret` endpoint suggests it may become a separate secret, so it's a separate option | Signs with whatever `webhookOptions(secret)` set, by default its read-only key |
| `POST /videos/fetch` response | No video id (per the spec); found by a unique temporary title | Returns a status model without an id |
| Replacing a file with a second `PUT` | Not relied on: replace uploads a new video | Rejects a second `PUT` with 400 |
| Moving the poster after creation | Not possible (only `thumbnail_1..5.jpg` or an image URL) | Accepts `thumbnailUrl=thumbnail_N.jpg` |
| AI caption language tags | `<lang>-auto` (from the player's `captions` parameter docs) | Creates `<lang>-auto` tracks |
| Player `t` format | `<seconds>s` (docs list `30s`, `1h20m45s`, `hh:mm:ss` and plain seconds) | Echoes parameters; doesn't play |
| Player `responsive` parameter | Supported (appears in Bunny's examples, not in its parameter table); only sent when you set it | Ignored |
| MP4 fallback file names | `play_{240,360,480,720,1080}p.mp4` | Serves the ones in `availableResolutions` when the library has MP4 fallback on |
| CDN token for Stream pull zones | Bunny's advanced (`HS256-`) token with `token_path`, checked against vectors from Bunny's reference implementation | Verifies tokens with the same algorithm |
| `dateUploaded` / `Timestamp` time zone | UTC, possibly without a `Z` | Sends dates without a time zone |
| Rate limits | None published; 429 and 5xx are retried | No rate limiting |
| `CDN Hostname` format | `vz-<id>-<suffix>.b-cdn.net` or a custom hostname | Uses `<fake>/cdn` |

## For integration

Proposed text for the files this change doesn't edit.

**README.md**, providers section:

> ### Bunny Stream
>
> ```ts
> import { bunnyStream } from 'payload-video-streaming/bunny'
>
> videoPlugin({ providers: [bunnyStream({ libraryId, apiKey, cdnHostname })] })
> ```
>
> Uploads go from the browser straight to Bunny with tus, signed by your server. Signed playback and MP4 downloads are library-wide settings on Bunny, so the admin shows them read-only. Set `embedTokenKey` and `cdnTokenKey` when the library uses token authentication, and `webhookSecret` (the library's Read-Only API key) to receive webhooks. Environment variables: `BUNNY_STREAM_LIBRARY_ID`, `BUNNY_STREAM_API_KEY`, `BUNNY_STREAM_CDN_HOSTNAME`, `BUNNY_STREAM_TOKEN_KEY`, `BUNNY_CDN_TOKEN_KEY`, `BUNNY_STREAM_WEBHOOK_SECRET`. See [docs/providers/bunny.md](docs/providers/bunny.md).

**CHANGELOG.md**, under "Unreleased":

> - Bunny Stream provider (`payload-video-streaming/bunny`): tus uploads straight to Bunny, import by URL, server uploads, library-wide signed playback (embed view tokens and CDN directory tokens for HLS), MP4 fallback downloads, caption upload and AI transcription, webhooks verified with the Read-Only API key, and `adoptExisting()`. `bunnyOptionsFromEnv()` and `videoOptionsFromEnv()` read the `BUNNY_*` variables.
> - `FakeBunnyStream` in `payload-video-streaming/testing`, and `npx payload-video-streaming fake --provider bunny`.
> - Admin: the "Signed playback" field is read-only for providers that sign per library, and "Allowed origins" and "Poster time" are hidden for providers that can't change them per video.

**TESTING.md**: add `bunny` to the `TEST_PROVIDER` / `VIDEO_PROVIDER` values, and mention `test/int/bunny`, `test/unit/bunny`, `test/live/bunny.test.ts` and `npm run cleanup:live:bunny`.
