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
| `delivery` | Mux hosts | `{ stream, image, player }` base URLs, e.g. a Mux custom domain |
| `apiBaseUrl` | `https://api.mux.com` | |
| `id`, `label` | `mux`, `Mux` | set `id` when you configure two Mux environments |

## What's supported

| Feature | Mux | Notes |
| --- | --- | --- |
| Browser uploads | yes | `put-chunked`: resumable `PUT`s with `Content-Range` to a one-time URL, in 256 KiB multiples; pause, resume and cancel work |
| Import from URL | yes | `POST /video/v1/assets` with `inputs[].url` |
| Server uploads | yes | a direct upload sent from the server, then the plugin waits for the asset |
| Encoding progress | yes | Mux reports `progress` while transcoding non-standard input and while optimizing; while ingesting it's 0, so the admin shows no percentage |
| Signed playback per video | yes | by swapping playback ids (below) |
| Allowed origins per video | no | use a [playback restriction](https://www.mux.com/docs/guides/secure-video-playback) (`playback.playbackRestrictionId`) for the whole environment |
| Poster time | yes | the asset's `thumbnail_time`, set once the video is ready |
| Captions upload | yes | WebVTT, fetched by Mux from a signed URL on your server |
| Generated captions | yes | en, es, it, pt, de, fr, auto (stable); pl, ru, nl, ca, tr, sv, uk, no, fi, sk, el, cs, hr, da, ro, bg (beta) |
| Downloads | yes, per video | static renditions `highest.mp4` (MP4) and `audio.m4a` (audio) |
| DASH | no | `source.dash` is not set |
| Webhooks | yes | `Mux-Signature` HMAC, deduplicated by event id |
| Adopt an existing environment | yes | cursor-paginated `GET /video/v1/assets`; `creator` matches `meta.creator_id` |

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

Mux decides public or signed per *playback id*, not per asset, and a playback id's policy can't change. Turning *Signed playback* on for a video adds a playback id with the `signed` policy and deletes the public one (and the reverse when it's turned off). The document's `playbackId` follows. Old URLs stop working right away: that's the point.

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

```
https://cms.example.com/api/videos/caption-source/3f9c…e1.vtt?expires=1764770000&sig=…
```

It's signed with your `PAYLOAD_SECRET` (HMAC-SHA256), works without a session for one hour, and is served by the plugin's `GET /api/videos/caption-source/:file` endpoint. Expired files are removed from the store the next time a caption is uploaded. Your server must be reachable from the internet for this, so caption uploads don't work from `localhost` against real Mux (they do against the fake). Uploading a language again replaces its track.

Generated captions use `POST /video/v1/assets/:id/tracks/:audioTrackId/generate-subtitles` on the asset's primary audio track. Mux recommends them only in the language spoken in the video.

### Downloads

*MP4* creates the `highest` static rendition and *Audio* the `audio-only` one. They take longer than the stream. Once ready, `playback.urls.downloadMp4` points at `stream.mux.com/{id}/highest.mp4` (signed with the `v` token for private videos). Add `?download=name` to make browsers save it.

### Player options

`videoIframeSrc()` maps the player options to [player.mux.com](https://player.mux.com/reference.md) parameters: `autoplay`, `muted` (always with autoplay), `loop`, `controls=false`, `start-time` (seconds), `preload` and `poster`. player.mux.com has no parameter for a default caption track, so `defaultTextTrack` is ignored. player.mux.com plays embeds with Video.js; `?player=mux-player` keeps the older Mux Player.

## Limits

- Rate limits: `POST` requests about 1 per second sustained (burst 20), other requests about 5 per second (burst 100). The client retries `429` (and `5xx` on idempotent requests) with exponential backoff, honouring `Retry-After`, up to three times.
- Upload URLs expire after `upload.timeoutSeconds` (default one hour).
- `passthrough` holds at most 255 characters, so a document's `meta` must fit in 255 characters of JSON. Titles are cut at 512 characters, `creator` at 128.
- The plugin keeps one playback id per policy and ignores DRM playback ids.

## Not verified against a live account

The integration was built from Mux's documentation and OpenAPI spec (read on 2026-12-03), tested against the in-process fake, and type-checked against `@mux/ts` 16.4. The live suite (`test/live/mux.test.ts`) exercises the items below but hasn't run yet, for lack of credentials:

| Item | What the plugin assumes | How the fake models it |
| --- | --- | --- |
| Maximum upload size and duration | size not documented, duration 12 hours; the plugin enforces neither | no limits |
| Resent chunks | bytes sent twice (a chunk resent after a pause) are ignored, as in Google Cloud Storage resumable uploads, which back Mux's upload URLs | ignores overlaps, rejects gaps with 400 |
| `308` `Range` header | reports the bytes received so far; the uploader continues from there | sends it on every `308` |
| `PATCH` `meta` | replaces the whole object, so the plugin sends `creator_id`/`external_id` back with a new title | replaces it |
| Clearing `passthrough` | an empty string is accepted | accepted |
| Captions by URL | Mux fetches our signed URL soon after `POST …/tracks` (well within the hour) | doesn't fetch; records the URL (`trackSources`) and marks the track ready after a delay |
| Token claims | `kid` in the JWT header and claims; image options as claims | checks `alg`, `kid`, signature, `exp`, `sub` and `aud` |
| Webhook timestamps | rejected when more than `toleranceSeconds` in the past *or* future (Mux's SDK checks only the past) | signs with the current time |
| Playback id swap | deleting a playback id stops its URLs promptly; CDN caches may lag | immediate |
| Upload `cors_origin` | the browser's `Origin` header is the right value | stored, not enforced |
| Generated captions for `auto` | Mux picks the language; the track then has a real `language_code` | uses the audio track's language |

## For integration

Proposed text for files this change doesn't edit.

### README

> **Mux.** `muxVideo()` from `payload-video-streaming/mux` stores videos on Mux Video: browser uploads with resumable chunks, imports, signed playback by playback id, captions (uploaded and generated), MP4/audio downloads, webhooks and adopting an existing environment. Configure it with Mux's own variables (`MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_SIGNING_KEY_ID`, `MUX_SIGNING_KEY_PRIVATE`, `MUX_WEBHOOK_SECRET`). See [docs/providers/mux.md](docs/providers/mux.md).

Feature table row: `| Mux | put-chunked uploads | signed playback per video (playback id swap) | captions upload + generated | MP4/audio per video | no DASH | progress (partial) |`

Local development: `VIDEO_PROVIDER=mux npm run dev` runs the dev app against the Mux fake (`npx payload-video-streaming-fake --provider mux` on its own).

### CHANGELOG

> ### Added
> - Mux provider: `muxVideo()` and helpers (`MuxClient`, `signMuxToken`, `verifyMuxWebhookSignature`, URL builders) in `payload-video-streaming/mux`; `muxOptionsFromEnv()` and `MUX_*` variables in `videoOptionsFromEnv()`; `FakeMux` in `payload-video-streaming/testing` and `--provider mux` for the fake CLI.
> - Core: providers can ask for a caption file's public URL (`captions.upload` context `publicUrl()`), served signed and short-lived at `GET /api/<collection>/caption-source/:file` from Payload's KV store.
> - Core: `resolveUpload()` may report why an upload will never become an asset; the document is marked `error`.
> - Core: pending uploads are cancelled (`deleteAsset({ uploadId })`) when replaced or when their document is deleted.
> - Core: a `playbackId` returned by `updateAsset()` is stored on the document.
>
> ### Fixed
> - Admin: saving a document after a two-step upload no longer overwrites `assetId`, `playbackId` and `uploadId` with the empty values the form loaded.

### TESTING

`TEST_PROVIDER=mux` runs the provider-neutral integration suites against the Mux fake, and `VIDEO_PROVIDER=mux npx playwright test` the E2E suite. Mux-only suites are in `test/int/mux` and `test/unit/mux`. `npm run test:live` includes `test/live/mux.test.ts` when `MUX_TOKEN_ID` and `MUX_TOKEN_SECRET` are set (it creates free test assets and a signing key unless `MUX_SIGNING_KEY_*` are set, and removes them); `npm run cleanup:live:mux` deletes leftovers.
