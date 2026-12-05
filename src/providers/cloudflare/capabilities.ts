import type { ProviderCapabilities, WebhookSetup } from '../../core/provider.js'
import { CLOUDFLARE_STATS_CAPABILITY } from './analytics.js'

export const CLOUDFLARE_CAPABILITIES: ProviderCapabilities = {
	adoptExisting: true,
	allowedOrigins: true,
	audioTracks: { language: false, rename: true, setDefault: true },
	captions: { generate: true, upload: true },
	dash: true,
	downloads: { managed: 'video', types: ['default', 'audio'] },
	importFromUrl: true,
	progress: true,
	serverUpload: true,
	// One setting for every video (`signedPlayback` option).
	signedPlayback: 'library',
	thumbnailTime: true,
	posterFrame: 'time',
	animatedPoster: 'clip',
	storyboard: 'generated',
	// Minutes delivered and countries, from the GraphQL Analytics API (see analytics.ts).
	stats: CLOUDFLARE_STATS_CAPABILITY,
	uploadProtocols: ['post', 'tus'],
	// Watermark profiles (`/stream/watermarks`), applied to new videos by uid.
	watermarks: 'profiles',
	webhooks: true,
}

/** @description How to point Cloudflare's webhook at the plugin. */
export const CLOUDFLARE_WEBHOOK_SETUP: WebhookSetup = {
	apiRegistration: true,
	secret: 'CLOUDFLARE_STREAM_WEBHOOK_SECRET (`webhook.secret`)',
	secretLocation:
		'the `secret` Cloudflare returned when the webhook URL was registered; registering again issues a new one',
	steps: [
		'Register the URL through the API: `npx payload-video-streaming webhooks --url <your site> --register cloudflare`. It prints the secret.',
		'Or call `PUT /accounts/<account id>/stream/webhook` with `{ "notificationUrl": "{url}" }` and keep the returned `result.secret`.',
		'Each Cloudflare account has one webhook URL: registering replaces the previous one.',
		'Set the secret as CLOUDFLARE_STREAM_WEBHOOK_SECRET (or `webhook.secret`).',
	],
}
