# Webhooks

Providers encode videos asynchronously. A webhook tells your site the moment a video is ready (or fails), so documents update without anyone polling.

Webhooks are optional. Without them, videos update while someone has them open in the admin, or on a schedule with [`syncPendingTask`](../README.md#status-updates-and-webhooks).

Each provider has its own endpoint, `POST /api/<collection>/webhook/<provider id>`. With the defaults, that's:

| Provider | URL to register | Secret |
| --- | --- | --- |
| Cloudflare Stream | `https://your-site.com/api/videos/webhook/cloudflare` | `CLOUDFLARE_STREAM_WEBHOOK_SECRET`: returned when you register the URL |
| Mux | `https://your-site.com/api/videos/webhook/mux` | `MUX_WEBHOOK_SECRET`: the webhook's signing secret in the Mux dashboard |
| Bunny Stream | `https://your-site.com/api/videos/webhook/bunny` | `BUNNY_STREAM_WEBHOOK_SECRET`: the library's Read-Only API key |

Without its secret, a provider's endpoint answers `404` and deliveries are ignored. With a wrong secret, deliveries answer `401`, and the server log says which secret to check.

## Set up with the CLI

Run this where your app's environment variables are (it reads `.env`):

```bash
npx payload-video-streaming webhooks --url https://your-site.com
```

It prints, for every provider configured in the environment:

- the exact URL to register;
- the variable the secret goes in, and whether it's set;
- step-by-step instructions for that provider.

Cloudflare's webhook can be registered through its API. This prints the new secret:

```bash
npx payload-video-streaming webhooks --url https://your-site.com --register cloudflare
```

Each Cloudflare account has **one** webhook URL. If another URL is registered, the command stops; pass `--force` to replace it.

**Mux and Bunny** are registered in their dashboards:

- **Mux:** Settings → Webhooks. Pick the environment your access token belongs to, create a webhook with the URL, and copy its signing secret into `MUX_WEBHOOK_SECRET`.
- **Bunny:** Stream → your library → API. Set the Webhook URL, and set the library's Read-Only API key (same page) as `BUNNY_STREAM_WEBHOOK_SECRET`.

After deploying, check every endpoint from outside:

```bash
npx payload-video-streaming webhooks --url https://your-site.com --check
```

The check sends an unsigned request to each URL. A correctly set up endpoint refuses it, which shows that:

- the URL reaches your app;
- the route exists;
- the server has the secret.

Other options:

- `--collection` and `--api-route`, if you changed the collection slug or Payload's API route;
- `VIDEO_SITE_URL` (or `PAYLOAD_PUBLIC_SERVER_URL`) instead of `--url`.

## Check webhooks in the admin

The videos list shows each provider's webhook state:

| State | What it means |
| --- | --- |
| **off** | No secret is set |
| **configured, nothing received yet** | Check that the URL is registered |
| **working** | Shows when the last delivery arrived |
| **refused the last delivery** | Shows the reason and which secret to check |

Expand a line for the URL to register (with a copy button) and the setup steps. Only users who may update every video see it.

The same information is available:

- at `GET /api/videos/webhooks/status`, for monitoring;
- from `getVideo(payload).webhookStatus(req?, 'https://your-site.com')` on the server.

Set `serverURL` in your Payload config to get complete URLs. Delivery history is kept in Payload's key-value store, so all instances of your app share it.

## Local development

Providers can't reach `localhost`. Either:

- rely on admin polling, which works with no setup; or
- expose your dev server with a tunnel and register the tunnel's URL.

For example, with Cloudflare's free quick tunnels (no account needed):

```bash
cloudflared tunnel --url http://localhost:3000
# → https://<random-words>.trycloudflare.com
npx payload-video-streaming webhooks --url https://<random-words>.trycloudflare.com
```

Quick-tunnel URLs change on every run. Use a separate webhook for development:

- **Cloudflare:** your account has only one webhook URL, so use a separate account for development.
- **Mux:** use a development environment.
- **Bunny:** use a development library.

Remove the development webhook when you're done.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `404` "Webhooks are not configured for …" | The secret isn't set where the app runs. The message names the variable |
| `404` with any other message | The URL is wrong. Check the collection slug, `routes.api`, and that the deployed app includes the plugin |
| `401` "Invalid webhook signature" | The secret doesn't match the provider's. The server log names the variable and where its value comes from. Also check that no proxy rewrites request bodies or drops headers |
| `400` "stale notification" or a stale signature | The delivery is older than `webhook.toleranceSeconds`: a late retry, or the server's clock is wrong |
| `200` with `"matched": false` | The video isn't tracked by this site (e.g. uploaded elsewhere in the same account). Harmless |
| Nothing arrives | The URL isn't registered, or isn't reachable from the internet. Run `--check` |

Every provider retries failed deliveries. Repeated deliveries are dropped by event id, and the plugin re-reads the video from the provider, so late or out-of-order deliveries can't move a video back to an earlier state.
