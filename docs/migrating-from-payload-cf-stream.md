# Migrating from payload-cf-stream

`payload-video-streaming` is the successor of `payload-cf-stream`. It's a clean break: names, options and the stored schema are provider-neutral now, and Cloudflare is one provider among several. Your Cloudflare videos don't move; only the Payload documents that track them change.

Migrating takes three steps:

1. Update the package, the config and your code (the renames below).
2. Migrate the documents, by **copying** them into the new `videos` collection or **in place** under the old slug.
3. Update your Cloudflare webhook URL, if you use one.

The migration never calls Cloudflare and is idempotent: run it as often as you like, documents that were already migrated are skipped. Try it with `--dry-run` (or `dryRun: true`) first, and back up your database.

## 1. Package and code

```bash
npm uninstall payload-cf-stream
npm install payload-video-streaming
npx payload generate:importmap
```

```ts
// Before
import { cfStreamPlugin } from 'payload-cf-stream'
cfStreamPlugin({ accountId, apiToken, signingKey, webhook: { secret }, upload: { requireSignedURLs: true, maxDurationSeconds: 600 } })

// After
import { videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'
videoPlugin({
  providers: [cloudflareStream({ accountId, apiToken, signingKey, webhook: { secret }, upload: { maxDurationSeconds: 600 } })],
  upload: { signedPlayback: true },
})
```

Cloudflare-specific options (`accountId`, `apiToken`, `apiBaseUrl`, `customerCode`, `deliveryBaseUrl`, `signingKey`, `webhook`, `fetch`, `upload.maxDurationSeconds`, `upload.directUploadMaxBytes`, `upload.tusChunkSize`, `upload.allowedOrigins`, `upload.expiryMinutes`, `upload.watermarkUID`, `upload.scheduledDeletionDays`, `playback.accessRules`, `playback.iframe`, `playback.thumbnail`) move into `cloudflareStream()`. Everything else stays on `videoPlugin()`.

| payload-cf-stream | payload-video-streaming |
| --- | --- |
| `cfStreamPlugin` | `videoPlugin` |
| `cfStreamOptionsFromEnv` | `videoOptionsFromEnv` (Cloudflare overrides go in `overrides.cloudflare`) |
| `cfStreamVideoField` | `videoField` |
| `cfStreamVideoBlock` (slug `cfStreamVideo`, interface `CFStreamVideoBlock`) | `videoBlock` (slug `video`, interface `VideoBlock`) |
| `cfStreamBlockReferences` | `videoBlockReferences` |
| `getCFStream(payload)` | `getVideo(payload)` |
| `getCFStream(payload).client` | `getVideo(payload).provider('cloudflare').client` |
| `getCFStream(payload).signToken()` | `getVideo(payload).provider('cloudflare').signToken()` |
| `getPlayback(doc, { accessRules })` | `getPlayback(doc, { providerOptions: { accessRules } })` |
| `deleteFromCloudflare` | `deleteFromProvider` |
| `upload.requireSignedURLs` | `upload.signedPlayback` |
| `upload.thumbnailTimestampPct` (0–1) | `upload.thumbnailTime` (seconds) |
| `upload.creator` | `upload.creator` (unchanged) |
| default collection slug `cf-stream-videos` | `videos` |
| jobs task `cfStreamSyncPending`, queue `cf-stream` | `videoSyncPending`, queue `videos` |
| `payload-cf-stream/cloudflare` | `payload-video-streaming/cloudflare` (helpers unchanged, plus `cloudflareStream`) |
| `payload-cf-stream/testing`: `FakeStream`, `startFakeStream` | `FakeCloudflareStream`, `startFakeCloudflareStream` (`fake.providerOptions` holds the provider options) |
| `npx payload-cf-stream-fake` | `npx payload-video-streaming-fake --provider cloudflare` |

Frontend (`payload-video-streaming/react`):

| payload-cf-stream | payload-video-streaming |
| --- | --- |
| `StreamVideo` | `Video` |
| `StreamClientVideo` | `ClientVideo` |
| `StreamIframe`, `StreamFrame`, `StreamPlaceholder` | `VideoIframe`, `VideoFrame`, `VideoPlaceholder` |
| `cfStreamJSXConverters` | `videoJSXConverters` |
| `getStreamSource`, `useStreamSource` | `getVideoSource`, `useVideoSource` |
| `isStreamSourceExpired`, `streamIframeSrc`, `streamAspectRatio`, `streamVideoId` | `isVideoSourceExpired`, `videoIframeSrc`, `videoAspectRatio`, `videoDocId` |
| `StreamSource` (`uid`, `dash`, `watch`) | `VideoSource` (`provider`, `assetId`; `dash` and `watch` optional) |
| `StreamPlayerProps`, `StreamPlayerOptions`, `StreamPlayerComponent` | `VideoPlayerProps`, `VideoPlayerOptions`, `VideoPlayerComponent` |
| `VideoBlock` | `VideoBlock` (unchanged) |
| `data-cf-stream-*` attributes | `data-video-frame`, `data-video-block`, `data-video-placeholder`, `data-video-block-label` |

Admin (`payload-video-streaming/client`): `useStreamUpload` → `useVideoUpload`, `StreamApiError` → `VideoApiError`.

REST responses changed shape:

- `POST /upload` takes `signedPlayback` (not `requireSignedURLs`) and returns `{ id, provider, assetId?, upload }`. `upload.protocol` is `post` (`upload.url`) or `tus` (`upload.uploadUrl`, `upload.chunkSize`) instead of `method`, `uploadURL` and `tusChunkSize`.
- Playback (the `playback` field and `GET /:id/playback`) has `provider`, `assetId` and `signedPlayback` instead of `uid` and `requiresSignedURLs`.
- Provider errors carry `provider` and `providerErrors` instead of `cloudflareErrors`.
- Statuses are neutral: `pendingupload` → `waiting`, `downloading`/`queued` → `queued`, `inprogress` → `processing`. Caption and download states use `processing` instead of `inprogress`, and downloads report `percent` instead of `percentComplete`.

Environment variables: every `CLOUDFLARE_*` variable still works. The three that configure the core now have neutral names, and the old ones are still read as fallbacks: `VIDEO_SIGNED_PLAYBACK` (`CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS`), `VIDEO_TOKEN_TTL_SECONDS` (`CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS`) and `VIDEO_SYNC_CRON` (`CLOUDFLARE_STREAM_SYNC_CRON`).

## 2. Documents

The schema changes like this:

| payload-cf-stream | payload-video-streaming |
| --- | --- |
| (new) | `provider`: `'cloudflare'` |
| `streamUID` | `assetId` (unique together with `provider`) |
| `status` (Cloudflare states) | `status` (neutral, see above) |
| `encodingProgress` | `progress` |
| `requireSignedURLs` | `signedPlayback` |
| `thumbnailTimestampPct` (0–1) | `thumbnailTime` (seconds: fraction × duration) |
| `replacedStreamUID` | `replacedAssetId` |
| `cloudflare` | `providerData` |
| (new) | `playbackId`, `uploadId` (unused by Cloudflare) |

`title`, `readyToStream`, `duration`, `width`, `height`, `size`, `allowedOrigins`, `captions`, `downloads`, `error`, `meta`, `creator`, `uploadedAt`, `readyAt` and `lastSyncedAt` keep their names.

### Option A: copy into the new collection

Keep the old collection readable while you migrate by adding `cfStreamLegacyCollection()`, the old schema without hooks or admin components:

```ts
import { cfStreamLegacyCollection, videoPlugin } from 'payload-video-streaming'

export default buildConfig({
  collections: [/* yours */, cfStreamLegacyCollection()], // slug `cf-stream-videos`
  plugins: [videoPlugin({ providers: [cloudflareStream({ … })] })], // new `videos` collection
})
```

Then run the migration from the CLI:

```bash
npx payload-video-streaming migrate-cf-stream --dry-run
npx payload-video-streaming migrate-cf-stream
```

or from code:

```ts
import { migrateFromCfStream } from 'payload-video-streaming'

const result = await migrateFromCfStream({ payload }) // from: 'cf-stream-videos', to: the plugin's collection
// → { mode: 'copy', total, migrated, skipped, dryRun, idMap: { '<old id>': <new id>, … } }
```

The CLI loads your Payload config like Payload's own CLI (`--config <path>`, or `PAYLOAD_CONFIG_PATH`, or Payload's usual locations) and prints the result as JSON. Options: `--from`, `--to`, `--provider`, `--dry-run`.

Copied documents get **new ids**, and the collection slug changes from `cf-stream-videos` to `videos`. Relationships that point at the old collection (`videoField`, blocks, your own `relationTo: 'cf-stream-videos'` fields) must be updated: change `relationTo` to the new slug and rewrite the stored ids with `result.idMap`. Documents without a `streamUID` (never uploaded) are skipped. When everything is migrated, remove `cfStreamLegacyCollection()` (and drop its table or collection).

### Option B: keep the old slug (in place)

To keep ids and relationships exactly as they are, keep the old slug and migrate the documents where they are. Add the old fields whose names changed with `cfStreamLegacyFields()` while you migrate, so their values can still be read:

```ts
import { cfStreamLegacyFields, videoPlugin } from 'payload-video-streaming'

videoPlugin({
  providers: [cloudflareStream({ … })],
  collection: {
    slug: 'cf-stream-videos',
    override: (c) => ({ ...c, fields: [...c.fields, ...cfStreamLegacyFields()] }),
  },
})
```

```bash
npx payload-video-streaming migrate-cf-stream --from cf-stream-videos --to cf-stream-videos
```

```ts
await migrateFromCfStream({ payload, from: 'cf-stream-videos', to: 'cf-stream-videos' })
// → { mode: 'in-place', total, migrated, skipped, … }
```

Each document gets `provider`, `assetId`, `progress`, `signedPlayback`, `thumbnailTime`, `replacedAssetId`, `providerData` and a neutral `status`; fields that kept their names are untouched. Documents that already have an `assetId` are skipped. Afterwards, remove `cfStreamLegacyFields()` from the override (and the old columns in a migration, if you use them).

If you keep using `videoField()`, `videoBlock()` or `useVideoSource()`, pass `collectionSlug: 'cf-stream-videos'` to them, since their default is now `videos`.

**Postgres.** `status` is a select field, which Postgres stores as an enum. Its values change (`pendingupload`, `downloading`, `queued`, `inprogress`, `ready`, `error`, `live-inprogress` → `waiting`, `queued`, `processing`, `ready`, `error`), so the migration that Payload generates for the schema change must convert existing rows rather than drop them. A sketch (check the enum and column names in your generated migration):

```sql
ALTER TABLE cf_stream_videos ALTER COLUMN status TYPE text;
UPDATE cf_stream_videos SET status = CASE status
  WHEN 'pendingupload' THEN 'waiting'
  WHEN 'downloading' THEN 'queued'
  WHEN 'queued' THEN 'queued'
  WHEN 'inprogress' THEN 'processing'
  WHEN 'live-inprogress' THEN 'processing'
  ELSE status END;
DROP TYPE enum_cf_stream_videos_status;
CREATE TYPE enum_cf_stream_videos_status AS ENUM ('waiting', 'queued', 'processing', 'ready', 'error');
ALTER TABLE cf_stream_videos ALTER COLUMN status TYPE enum_cf_stream_videos_status USING status::enum_cf_stream_videos_status;
```

If the status column has already been converted (or emptied) by the time the documents are migrated, the in-place migration takes each document's status from the stored Cloudflare payload (`cloudflare.status.state`). If you'd rather not touch the enum, use the copy mode instead. SQLite and MongoDB need nothing extra.

## 3. Webhook

The webhook endpoint is per provider now: `/api/<slug>/webhook/cloudflare` (default `/api/videos/webhook/cloudflare`, or `/api/cf-stream-videos/webhook/cloudflare` when you kept the old slug). Register the new URL with Cloudflare (each account has one webhook URL):

```bash
curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"notificationUrl":"https://your-site.com/api/videos/webhook/cloudflare"}' \
  https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/webhook
```

Set the `secret` from the response as `CLOUDFLARE_STREAM_WEBHOOK_SECRET` (or `webhook.secret`), in case it changed.
