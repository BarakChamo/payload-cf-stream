import type { ProviderCapabilities, WebhookSetup } from '../../core/provider.js'

export const BUNNY_CAPABILITIES: ProviderCapabilities = {
	adoptExisting: true,
	// Embedding is restricted per library (allowed referrers), not per video.
	allowedOrigins: false,
	captions: { generate: true, upload: true },
	dash: false,
	// MP4 fallback is a library setting (EnableMP4Fallback) that applies to new uploads.
	downloads: { managed: 'library', types: ['default'] },
	importFromUrl: true,
	progress: true,
	serverUpload: true,
	// Token authentication (embed and CDN) is a library setting.
	signedPlayback: 'library',
	// The poster position is applied when a video is created; Bunny has no API to move it afterwards.
	thumbnailTime: false,
	// Afterwards, editors choose one of Bunny's generated thumbnails, or an image.
	posterFrame: 'choices',
	// Bunny's own animated preview (preview.webp); its range can't be chosen.
	animatedPoster: 'preview',
	// Over Bunny's seek sprites (`storyboardVtt()`).
	storyboard: 'generated',
	// GET /library/{id}/statistics (1 year back) and each video's heatmap.
	stats: {
		granularities: ['day', 'hour'],
		historyDays: 365,
		library: true,
		metrics: ['countries', 'retention', 'views', 'watchTime'],
	},
	uploadProtocols: ['tus'],
	webhooks: true,
}

/** @description How to point Bunny's webhook at the plugin. */
export const BUNNY_WEBHOOK_SETUP: WebhookSetup = {
	secret: 'BUNNY_STREAM_WEBHOOK_SECRET (`webhook.secret`)',
	secretLocation:
		"the video library's Read-Only API key (Stream → your library → API), which Bunny signs webhooks with",
	steps: [
		'In the bunny.net dashboard, open Stream → your library → API and set the Webhook URL to {url}.',
		"Set the library's Read-Only API key (same page) as BUNNY_STREAM_WEBHOOK_SECRET (or `webhook.secret`).",
	],
}
