# Examples

Copy-pasteable snippets for common setups. They're type-checked against the plugin on every CI run (`npm run typecheck`), and the testing example runs as part of the integration suite. In your project, `@payload-config` is your own config alias, and `payload-cf-stream` is the installed package.

| Example | What it shows |
| --- | --- |
| [`basic/`](./basic/payload.config.ts) | Minimal config from environment variables, plus a `posts` collection that references a video |
| [`private-videos/`](./private-videos/payload.config.ts) | Members-only videos: signed URLs by default, local token signing, an `access.playback` rule, owner-scoped editor access and token access rules |
| [`webhook-free-sync/`](./webhook-free-sync/) | Keeping status current without webhooks: the scheduled `syncPendingTask.cron` ([config](./webhook-free-sync/payload.config.ts)), or a serverless cron route ([sync-route.ts](./webhook-free-sync/sync-route.ts)) |
| [`video-blocks/`](./video-blocks/payload.config.ts) | The video block in a layout builder (inline or referenced by slug) and in Lexical rich text, with default player settings |
| [`frontend/`](./frontend/) | Next.js pages that render videos: a [video field](./frontend/page.tsx), [layout blocks](./frontend/layout-blocks/page.tsx), [rich text](./frontend/rich-text/page.tsx) and the [same pages with your own player](./frontend/custom-player/page.tsx). The dev app serves them under `/examples/…`, and the E2E suite tests them |
| [`players/`](./players/) | Bring your own player: an [hls.js player](./players/HlsJsPlayer.tsx) (tested end to end), plus [snippets](./players/README.md) for native video, Video.js, Vidstack, Shaka, dash.js and mobile apps |
| [`custom-upload/`](./custom-upload/) | Uploading from your own frontend: a React [UploadButton](./custom-upload/UploadButton.tsx) with progress, pause and resume, or a [framework-free version](./custom-upload/vanilla-upload.ts) |
| [`server-scripts/`](./server-scripts/) | Server-side work: [upload a file and import by URL](./server-scripts/upload-and-import.ts), [adopt an existing Cloudflare library](./server-scripts/adopt-existing.ts), [create a signing key and register the webhook](./server-scripts/setup-cloudflare.ts), and [Payload-free helpers](./server-scripts/standalone-helpers.ts) for webhook verification and token signing |
| [`testing-with-the-fake/`](./testing-with-the-fake/videos.test.ts) | Testing your own app against the built-in Cloudflare Stream emulator, with no account, network or containers |

The repository's [dev app](../dev) is also a complete working setup. Run `npm run dev` to try the admin UI against the fake server, or against your account when `.env` has credentials.
