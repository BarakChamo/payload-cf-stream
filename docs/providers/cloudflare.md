# Cloudflare Stream

`cloudflareStream()` stores videos on [Cloudflare Stream](https://developers.cloudflare.com/stream/). It talks to the Stream REST API with `fetch`, so nothing from Cloudflare is installed in your app.

```ts
import { videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'

videoPlugin({
  providers: [
    cloudflareStream({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
      apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
      // Only for private (signed) videos at scale:
      signingKey: { keyId: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID!, pem: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM! },
      // Optional, see "Webhook":
      webhook: { secret: process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET },
    }),
  ],
})
```

Or let `videoOptionsFromEnv()` read the [environment variables](../configuration.md#environment-variables). Every option is in the [configuration reference](../configuration.md#cloudflarestream).

## Setup

1. **Account ID:** the 32-character hex string in the dashboard URL (`dash.cloudflare.com/<ACCOUNT_ID>/…`).
2. **Enable Stream** (**Media → Stream**) and buy storage minutes. Until you do, uploads fail with `10011 Storage capacity exceeded`.
3. **API token:** go to **My Profile → API Tokens → Create Custom Token**.
   - Permission: **Account · Stream · Edit**.
   - Account resources: **Include → your account**.
4. *Optional:* the **customer code**, the `XXXX` in `customer-XXXX.cloudflarestream.com`. The provider discovers it automatically; setting it saves one API call.
5. *Optional, for signed URLs at scale:* a **signing key**. Cloudflare shows its PEM only once:
   ```bash
   curl -X POST -H "Authorization: Bearer $TOKEN" \
     https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/stream/keys
   ```
   Store `result.id` and `result.pem` (usable as returned) as `CLOUDFLARE_STREAM_SIGNING_KEY_ID` and `CLOUDFLARE_STREAM_SIGNING_KEY_PEM`. [`examples/server-scripts/setup-cloudflare.ts`](../../examples/server-scripts/setup-cloudflare.ts) does this for you.
6. *Optional:* a **webhook**. Register the URL and print its secret:
   ```bash
   npx payload-video-streaming webhooks --url https://your-site.com --register cloudflare
   ```
   - Set the printed secret as `CLOUDFLARE_STREAM_WEBHOOK_SECRET`.
   - Each account has **one** webhook URL; the command won't replace another one without `--force`.
   - Cloudflare can't call localhost, so in development the admin polls for status instead. See [Webhooks](../webhooks.md#local-development).

## What works on Cloudflare

| Feature | Details |
| --- | --- |
| Browser upload | One POST for files up to `directUploadMaxBytes` (200 MB), resumable tus above that |
| Import by URL, server upload, adopt an existing library | ✓ |
| Signed playback | Per video. Signed locally with `signingKey`, or through the rate-limited `/token` API without one |
| Allowed origins | Per video |
| Poster time | ✓ (stored by Cloudflare as a fraction of the duration) |
| Captions | WebVTT upload, AI generation (12 languages) |
| Downloads | MP4 and audio, per video |
| HLS / DASH | ✓ / ✓ |
| Webhooks | `Webhook-Signature` HMAC with a timestamp |

## Good to know

- **One webhook URL per account.** Environments that share an account should rely on the [sync-pending job](../webhooks.md) instead.
- **The `/token` API is rate-limited.** Configure a `signingKey` for production traffic.
- **`maxDurationSeconds` reserves storage minutes** until an upload completes. Lower it with `upload.maxDurationSeconds` when uploads are short.
- **AI captions need an audio track.** Videos without one fail with `10066 Missing Audio`.
- **Regions and data localization:** see the [configuration reference](../configuration.md#regions-and-data-localization-cloudflare).

## Testing without an account

`startFakeCloudflareStream()` from `payload-video-streaming/testing` runs an in-memory emulator of the Stream API, uploads (including tus) and delivery. See [`examples/testing-with-the-fake`](../../examples/testing-with-the-fake/videos.test.ts).
