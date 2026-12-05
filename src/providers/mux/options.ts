import { isAbsoluteUrl, isOptionsObject, nonEmpty, trimBaseUrl } from '../optionHelpers.js'
import { MUX_CHUNK_MULTIPLE } from './client.js'
import type { MuxSigningKeyInput } from './signing.js'
import type { MuxAnimatedOptions, MuxDeliveryBaseUrls, MuxThumbnailOptions } from './urls.js'
import { MUX_DELIVERY_BASE_URLS } from './urls.js'

/** @description Default chunk size for browser uploads: 16 MiB (a multiple of Mux's 256 KiB). */
export const MUX_DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024

export interface MuxVideoOptions {
	/** @description Defaults to `https://api.mux.com`. Override for tests or proxies. */
	apiBaseUrl?: string
	/**
	 * @description Mux Data for players you bring yourself (hls.js, Video.js…, with `mux-embed`). The
	 * environment key is a public, browser-side key (Mux dashboard → Settings → Environments): it is
	 * added to each Mux video's playback data as `muxDataEnvKey`, and `monitorMuxData()` passes it to
	 * `mux-embed`. Not needed for the Mux Player iframe the plugin embeds, which reports to Mux Data
	 * by itself. Env: `MUX_DATA_ENV_KEY`.
	 */
	data?: { envKey?: string }
	/**
	 * @description Delivery hosts, e.g. for a Mux custom domain (`{ stream:
	 * 'https://stream.example.com', image: 'https://image.example.com' }`) or a fake. Default:
	 * `stream.mux.com`, `image.mux.com`, `player.mux.com`.
	 */
	delivery?: Partial<MuxDeliveryBaseUrls>
	/** @description Custom fetch (mainly for tests). */
	fetch?: typeof fetch
	/**
	 * @description Provider id stored on documents. Default `mux`. Set it when you configure two
	 * environments.
	 */
	id?: string
	/** @description Admin label. Default `Mux`. */
	label?: string
	/** @description Playback URL defaults. */
	playback?: {
		/**
		 * @description Animated preview options (in the URL for public videos, in the `g` token for
		 * signed ones).
		 */
		animated?: MuxAnimatedOptions
		/**
		 * @description A playback restriction (allowed referrers / user agents) added to every signed
		 * token.
		 */
		playbackRestrictionId?: string
		/** @description Poster options (in the URL for public videos, in the `t` token for signed ones). */
		thumbnail?: MuxThumbnailOptions
	}
	/**
	 * @description Signed playback for every video this provider stores (Mux playback policy
	 * `signed`): their URLs only play with a token, which readers get when `access.playback` allows.
	 * Requires `signingKey`. Switching it replaces a video's playback ID, so old URLs stop working.
	 * Videos created under another setting are updated when they next sync (or all at once with
	 * `getVideo(payload).applySigning()`). Default false. Env: `MUX_SIGNED_PLAYBACK`.
	 */
	signedPlayback?: boolean
	/**
	 * @description Signing key for signed playback (`POST /system/v1/signing-keys`): its id and the
	 * base64 private key Mux returned. Without it, signed videos get no playback URLs (Mux has no API
	 * that mints tokens).
	 */
	signingKey?: MuxSigningKeyInput
	/** @description Access token id (`MUX_TOKEN_ID`), with Mux Video read + write permission. */
	tokenId: string
	/** @description Access token secret (`MUX_TOKEN_SECRET`). */
	tokenSecret: string
	/** @description Upload defaults. */
	upload?: {
		/**
		 * @description Browser upload chunk size in bytes, rounded down to a multiple of 256 KiB.
		 * Default 16 MiB.
		 */
		chunkSize?: number
		/**
		 * @description `cors_origin` of direct uploads. Default: the origin of the browser that asked for the upload
		 * (from the request's `Origin` header), else `*`.
		 */
		corsOrigin?: string
		/** @description Highest resolution Mux stores. Default: Mux's (1080p). */
		maxResolutionTier?: '1080p' | '1440p' | '2160p'
		/**
		 * @description How long to wait for Mux to create the asset after a server-side upload, in ms.
		 * Default 60000.
		 */
		serverUploadTimeoutMs?: number
		/** @description Create test assets (watermarked, deleted after 24h, free). Default false. */
		test?: boolean
		/** @description Seconds an unused upload URL stays valid. Default 3600 (Mux's default). */
		timeoutSeconds?: number
		/** @description Mux video quality. Default: Mux's (`basic` or the environment default). */
		videoQuality?: 'basic' | 'plus' | 'premium'
	}
	/**
	 * @description Webhook verification. Without a secret the provider's webhook endpoint is
	 * disabled.
	 */
	webhook?: {
		/** @description The signing secret of the webhook in the Mux dashboard (`MUX_WEBHOOK_SECRET`). */
		secret?: string
		/** @description Max clock skew in seconds. Default 300. */
		toleranceSeconds?: number
	}
}

export interface ResolvedMuxVideoOptions {
	apiBaseUrl?: string
	data: { envKey?: string }
	delivery: MuxDeliveryBaseUrls
	fetch?: typeof fetch
	id: string
	label: string
	playback: {
		animated?: MuxAnimatedOptions
		playbackRestrictionId?: string
		thumbnail?: MuxThumbnailOptions
	}
	signedPlayback?: boolean
	signingKey?: MuxSigningKeyInput
	tokenId: string
	tokenSecret: string
	upload: {
		chunkSize: number
		corsOrigin?: string
		maxResolutionTier?: '1080p' | '1440p' | '2160p'
		serverUploadTimeoutMs: number
		test: boolean
		timeoutSeconds: number
		videoQuality?: 'basic' | 'plus' | 'premium'
	}
	webhook: { secret?: string; toleranceSeconds: number }
}

const fail = (message: string): never => {
	throw new Error(`[payload-video-streaming] muxVideo: ${message}`)
}

/** @description Rounds a chunk size down to Mux's 256 KiB multiple (at least one multiple). */
export const normalizeMuxChunkSize = (size: number = MUX_DEFAULT_CHUNK_SIZE): number =>
	Math.max(MUX_CHUNK_MULTIPLE, Math.floor(size / MUX_CHUNK_MULTIPLE) * MUX_CHUNK_MULTIPLE)

const checkUrl = (key: string, value: string | undefined): void => {
	if (value !== undefined && value !== '' && !isAbsoluteUrl(value)) {
		fail(`\`${key}\` must be an absolute URL`)
	}
}

const validateCredentials = (options: MuxVideoOptions): void => {
	if (!isOptionsObject(options)) {
		fail('options are required')
	}
	if (!options.tokenId) {
		fail(
			'`tokenId` is required (MUX_TOKEN_ID: an access token with Mux Video read and write permission).',
		)
	}
	if (!options.tokenSecret) {
		fail('`tokenSecret` is required (MUX_TOKEN_SECRET).')
	}
}

const validateSigning = (options: MuxVideoOptions): void => {
	if (options.signedPlayback === true && options.signingKey === undefined) {
		fail(
			'`signedPlayback` needs a `signingKey` (MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE): Mux has no API that mints tokens, so signed videos would not play.',
		)
	}
	if (options.signingKey !== undefined) {
		if (!options.signingKey.keyId) {
			fail('`signingKey.keyId` is required (MUX_SIGNING_KEY_ID)')
		}
		if (!options.signingKey.privateKey) {
			fail('`signingKey.privateKey` is required (MUX_SIGNING_KEY_PRIVATE)')
		}
	}
}

const resolveUploadNumbers = (
	options: MuxVideoOptions,
): { chunkSize: number | undefined; timeoutSeconds: number } => {
	const timeoutSeconds = options.upload?.timeoutSeconds ?? 3600
	// Mux accepts 60 s to 7 days.
	if (!(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 60 && timeoutSeconds <= 604_800)) {
		fail('`upload.timeoutSeconds` must be a whole number of seconds between 60 and 604800')
	}
	const chunkSize = options.upload?.chunkSize
	if (chunkSize !== undefined && !(chunkSize > 0)) {
		fail('`upload.chunkSize` must be a positive number of bytes')
	}
	return { chunkSize, timeoutSeconds }
}

const resolveDelivery = (options: MuxVideoOptions): MuxDeliveryBaseUrls => ({
	image: trimBaseUrl(options.delivery?.image) ?? MUX_DELIVERY_BASE_URLS.image,
	player: trimBaseUrl(options.delivery?.player) ?? MUX_DELIVERY_BASE_URLS.player,
	stream: trimBaseUrl(options.delivery?.stream) ?? MUX_DELIVERY_BASE_URLS.stream,
})

/**
 * @description Validates Mux options and fills defaults. Throws descriptive errors for
 * misconfiguration.
 */
export const resolveMuxOptions = (options: MuxVideoOptions): ResolvedMuxVideoOptions => {
	validateCredentials(options)
	validateSigning(options)
	checkUrl('apiBaseUrl', options.apiBaseUrl)
	for (const [key, value] of Object.entries(options.delivery ?? {})) {
		checkUrl(`delivery.${key}`, value)
	}
	const { chunkSize, timeoutSeconds } = resolveUploadNumbers(options)
	return {
		apiBaseUrl: trimBaseUrl(options.apiBaseUrl),
		data: { envKey: nonEmpty(options.data?.envKey?.trim()) },
		delivery: resolveDelivery(options),
		fetch: options.fetch,
		id: options.id ?? 'mux',
		label: options.label ?? 'Mux',
		playback: {
			animated: options.playback?.animated,
			playbackRestrictionId: nonEmpty(options.playback?.playbackRestrictionId),
			thumbnail: options.playback?.thumbnail,
		},
		signedPlayback: options.signedPlayback,
		signingKey: options.signingKey,
		tokenId: options.tokenId,
		tokenSecret: options.tokenSecret,
		upload: {
			chunkSize: normalizeMuxChunkSize(chunkSize),
			corsOrigin: nonEmpty(options.upload?.corsOrigin),
			maxResolutionTier: options.upload?.maxResolutionTier,
			serverUploadTimeoutMs: options.upload?.serverUploadTimeoutMs ?? 60_000,
			test: Boolean(options.upload?.test),
			timeoutSeconds,
			videoQuality: options.upload?.videoQuality,
		},
		webhook: {
			secret: nonEmpty(options.webhook?.secret),
			toleranceSeconds: options.webhook?.toleranceSeconds ?? 300,
		},
	}
}
