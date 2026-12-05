/** @description Webhook, endpoint and capability shapes of a provider (see `./provider.ts`). */
import type { PayloadRequest } from 'payload'

import type { DownloadType, NeutralAsset, ProviderRef } from './providerAssets.js'
import type { UploadProtocol } from './providerUploads.js'
import type { StatsCapability } from './stats.js'

export interface WebhookEvent {
	/**
	 * @description The asset's current state, when the notification carries it. Otherwise the core
	 * fetches it.
	 */
	asset?: NeutralAsset
	/** @description Delivery id, used to drop duplicate deliveries. */
	eventId?: string
	ref: ProviderRef
}

export type WebhookResult =
	| { events: WebhookEvent[]; ok: true }
	| { ok: false; reason: string; status: 400 | 401 }

/**
 * @description How to set up a provider's webhook, for the `webhooks` CLI command, the admin's
 * webhook status and error messages. Steps may contain `{url}`, replaced with the endpoint URL to
 * register.
 */
export interface WebhookSetup {
	/**
	 * @description The URL can be registered through the provider's API (`npx payload-video-streaming
	 * webhooks --register`).
	 */
	apiRegistration?: boolean
	/** @description Where the secret is configured, e.g. "MUX_WEBHOOK_SECRET (`webhook.secret`)". */
	secret: string
	/**
	 * @description Where the correct secret value is found, e.g. "the webhook's signing secret in the
	 * Mux dashboard".
	 */
	secretLocation: string
	/** @description How to register the URL, one step per entry. */
	steps: string[]
}

/** @description Present only when webhooks are configured (e.g. a signing secret was given). */
export interface ProviderWebhook {
	/**
	 * @description Verifies a notification and turns it into events. `rawBody` is the exact request
	 * body.
	 */
	handle(input: { headers: Headers; rawBody: string }): Promise<WebhookResult>
}

/** @description An extra endpoint, mounted at `/api/<collection>/providers/<provider id><path>`. */
export interface ProviderEndpoint {
	/**
	 * @description Who may call it, checked against the videos collection's access: `update` (default) for callers
	 * who may update videos, `read` for callers who may read them, or `public` for anyone (e.g. a
	 * callback the provider calls, which must then authenticate the request itself).
	 */
	access?: 'public' | 'read' | 'update'
	handler: (req: PayloadRequest) => Promise<Response>
	method: 'delete' | 'get' | 'patch' | 'post' | 'put'
	path: string
}

export interface ProviderCapabilities {
	/** @description `listAssets` is implemented, so `adoptExisting()` works. */
	adoptExisting: boolean
	/** @description Per-video embed allow-list (`allowedOrigins`). */
	allowedOrigins: boolean
	/**
	 * @description Extra audio tracks from a URL (requires `audioTracks`): whether a language is
	 * required, renaming, a default track. Default: none.
	 */
	audioTracks?: false | { language: boolean; rename: boolean; setDefault: boolean }
	/** @description Caption tracks: WebVTT upload and/or automatic generation. Requires `captions`. */
	captions: false | { generate: boolean; upload: boolean }
	/** @description Playback URLs include a DASH manifest. */
	dash: boolean
	/**
	 * @description MP4 / audio downloads. `video`: enabled per video from the admin (requires `downloads`).
	 * `library`: configured provider-wide; the admin only shows the state.
	 */
	downloads: false | { managed: 'library' | 'video'; types: readonly DownloadType[] }
	/** @description `importFromUrl` is implemented. */
	importFromUrl: boolean
	/** @description The provider reports an encoding percentage while processing. */
	progress: boolean
	/** @description `uploadFile` is implemented. */
	serverUpload: boolean
	/**
	 * @description `library`: one setting for every video of the provider (its configuration, `signsPlayback`);
	 * read-only per video. `video`: a per-video toggle (for custom providers). false: never signed.
	 */
	signedPlayback: 'library' | 'video' | false
	/** @description The poster frame can be chosen (`thumbnailTime`). */
	thumbnailTime: boolean
	/**
	 * @description How editors choose a still poster. `time`: any frame (`thumbnailTime`). `choices`:
	 * one of the provider's generated thumbnails (`posterChoices()`). Default: `time` when
	 * `thumbnailTime`, else none.
	 */
	posterFrame?: 'choices' | 'time' | false
	/**
	 * @description Animated posters. `clip`: any start and length. `preview`: the provider's own fixed preview.
	 * Default: none.
	 */
	animatedPoster?: 'clip' | 'preview' | false
	/**
	 * @description Seek-preview thumbnails (`urls.storyboard`). `native`: the provider publishes
	 * them. `generated`: the plugin serves a WebVTT track of `frameUrl()` frames, or
	 * `storyboardVtt()`'s. Default: none.
	 */
	storyboard?: 'generated' | 'native' | false
	/**
	 * @description Viewing stats (`stats`): which metrics, how far back, and whether library totals
	 * exist. Default: none.
	 */
	stats?: StatsCapability
	/** @description Protocols `createDirectUpload` may return. */
	uploadProtocols: readonly UploadProtocol[]
	/**
	 * @description Watermarks burned in at encode time (`AssetSettings.watermark`). `profiles`: the
	 * provider keeps reusable profiles (`watermarks.createProfile()`), and new assets get the
	 * profile's id. `overlay`: the spec is sent with every new asset. Default: none.
	 */
	watermarks?: 'overlay' | 'profiles' | false
	/** @description The provider can send signed webhooks (configured separately, see `webhook`). */
	webhooks: boolean
}
