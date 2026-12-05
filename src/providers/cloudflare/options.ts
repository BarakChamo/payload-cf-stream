import { isAbsoluteUrl, isOptionsObject, nonEmpty, trimBaseUrl } from '../optionHelpers.js'
import { BASIC_UPLOAD_MAX_BYTES } from './client.js'
import { normalizeTusChunkSize, TUS_DEFAULT_CHUNK_SIZE } from './tus.js'
import type { StreamAccessRule } from './types.js'
import type { IframeOptions, ThumbnailOptions } from './urls.js'

export interface CloudflareSigningKey {
	/** @description JWK (object, JSON or base64 JSON as returned by Cloudflare). */
	jwk?: object | string
	/** @description Key id returned by `POST /stream/keys`. */
	keyId: string
	/** @description PEM (raw or base64 as returned by Cloudflare). */
	pem?: string
}

export interface CloudflareStreamOptions {
	/** @description Cloudflare account id. */
	accountId: string
	/**
	 * @description API token for viewing stats, with the Account > Account Analytics > Read permission. Default:
	 * `apiToken` (which then needs that permission too). Env: `CLOUDFLARE_STREAM_ANALYTICS_TOKEN`.
	 */
	analyticsToken?: string
	/** @description Defaults to https://api.cloudflare.com/client/v4. Override for tests or proxies. */
	apiBaseUrl?: string
	/** @description API token with Account > Stream > Edit permission. */
	apiToken: string
	/**
	 * @description The `XXXX` in `customer-XXXX.cloudflarestream.com`. If omitted it is discovered automatically
	 * from Cloudflare API responses and cached. Ignored when `deliveryBaseUrl` is set.
	 */
	customerCode?: string
	/**
	 * @description Base URL for playback/delivery URLs, e.g. a custom or regional hostname
	 * (`https://video.example.com`). Defaults to
	 * `https://customer-<customerCode>.cloudflarestream.com`.
	 */
	deliveryBaseUrl?: string
	/** @description Custom fetch (mainly for tests). */
	fetch?: typeof fetch
	/**
	 * @description Provider id stored on documents. Default `cloudflare`. Set it when you configure
	 * two accounts.
	 */
	id?: string
	/** @description Admin label. Default `Cloudflare Stream`. */
	label?: string
	/** @description Playback URL defaults. */
	playback?: {
		/** @description Default access rules embedded in signed tokens (at most 5). */
		accessRules?: StreamAccessRule[]
		/** @description Default iframe player options. */
		iframe?: IframeOptions
		/** @description Default thumbnail options. */
		thumbnail?: ThumbnailOptions
	}
	/**
	 * @description Signed playback for every video this provider stores: their URLs only play with a
	 * token, which readers get when `access.playback` allows. Videos created under another setting
	 * are updated when they next sync (or all at once with `getVideo(payload).applySigning()`).
	 * Default false. Env: `CLOUDFLARE_STREAM_SIGNED_PLAYBACK`.
	 */
	signedPlayback?: boolean
	/**
	 * @description Self-signing key for signed URLs. Without it, tokens are minted via Cloudflare's
	 * /token API.
	 */
	signingKey?: CloudflareSigningKey
	/** @description Upload defaults. */
	upload?: {
		/** @description Restrict playback to these hostnames by default. */
		allowedOrigins?: string[]
		/**
		 * @description Files above this size use tus resumable uploads. Default 200MB (Cloudflare's
		 * basic upload limit).
		 */
		directUploadMaxBytes?: number
		/** @description Upload URL validity in minutes. Default 360 (6h). */
		expiryMinutes?: number
		/**
		 * @description Max video duration Cloudflare will accept (storage is reserved for it). Default
		 * 3600 (1h). Max 36000.
		 */
		maxDurationSeconds?: number
		/**
		 * @description Automatically delete new videos after this many days (Cloudflare
		 * `scheduledDeletion`): 30 to 1096, Cloudflare's limits. Default: never.
		 */
		scheduledDeletionDays?: number
		/** @description Tus chunk size in bytes. Default 50MiB (normalised to Cloudflare's constraints). */
		tusChunkSize?: number
		/** @description Watermark profile uid applied to new uploads. */
		watermarkUID?: string
	}
	/**
	 * @description Webhook verification. Without a secret the provider's webhook endpoint is
	 * disabled.
	 */
	webhook?: {
		secret?: string
		/** @description Max clock skew in seconds. Default 300. */
		toleranceSeconds?: number
	}
}

export interface ResolvedCloudflareStreamOptions {
	accountId: string
	analyticsToken?: string
	apiBaseUrl?: string
	apiToken: string
	customerCode?: string
	deliveryBaseUrl?: string
	fetch?: typeof fetch
	id: string
	label: string
	playback: {
		accessRules?: StreamAccessRule[]
		iframe?: IframeOptions
		thumbnail?: ThumbnailOptions
	}
	signedPlayback?: boolean
	signingKey?: CloudflareSigningKey
	upload: {
		allowedOrigins: string[]
		directUploadMaxBytes: number
		expiryMinutes: number
		maxDurationSeconds: number
		scheduledDeletionDays?: number
		tusChunkSize: number
		watermarkUID?: string
	}
	webhook: { secret?: string; toleranceSeconds: number }
}

const fail = (message: string): never => {
	throw new Error(`[payload-video-streaming] cloudflareStream: ${message}`)
}

const validateCredentials = (options: CloudflareStreamOptions): void => {
	if (!isOptionsObject(options)) {
		fail('options are required')
	}
	if (!options.accountId) {
		fail('`accountId` is required (your Cloudflare account id).')
	}
	if (!options.apiToken) {
		fail('`apiToken` is required (an API token with Account > Stream > Edit permission).')
	}
}

const resolveUploadLimits = (
	options: CloudflareStreamOptions,
): { directUploadMaxBytes: number; maxDurationSeconds: number } => {
	const maxDurationSeconds = options.upload?.maxDurationSeconds ?? 3600
	if (!(maxDurationSeconds >= 1 && maxDurationSeconds <= 36_000)) {
		fail('`upload.maxDurationSeconds` must be between 1 and 36000')
	}
	const directUploadMaxBytes = options.upload?.directUploadMaxBytes ?? BASIC_UPLOAD_MAX_BYTES
	if (!(directUploadMaxBytes >= 0 && directUploadMaxBytes <= BASIC_UPLOAD_MAX_BYTES)) {
		fail(`\`upload.directUploadMaxBytes\` must be between 0 and ${BASIC_UPLOAD_MAX_BYTES}`)
	}
	return { directUploadMaxBytes, maxDurationSeconds }
}

const validateSigningKey = (signingKey: CloudflareSigningKey | undefined): void => {
	if (signingKey === undefined) {
		return
	}
	if (!signingKey.keyId) {
		fail('`signingKey.keyId` is required')
	}
	const hasPem = signingKey.pem !== undefined && signingKey.pem !== ''
	const hasJwk = signingKey.jwk !== undefined && signingKey.jwk !== ''
	if (!hasPem && !hasJwk) {
		fail('`signingKey` requires `pem` or `jwk`')
	}
}

const validateScheduledDeletion = (scheduledDeletionDays: number | undefined): void => {
	if (
		scheduledDeletionDays !== undefined &&
		!(scheduledDeletionDays >= 30 && scheduledDeletionDays <= 1096)
	) {
		fail(
			'`upload.scheduledDeletionDays` must be between 30 and 1096 days (Cloudflare rejects uploads otherwise)',
		)
	}
}

const validateUrls = (options: CloudflareStreamOptions): void => {
	for (const [key, value] of [
		['apiBaseUrl', options.apiBaseUrl],
		['deliveryBaseUrl', options.deliveryBaseUrl],
	] as const) {
		if (value !== undefined && value !== '' && !isAbsoluteUrl(value)) {
			fail(`\`${key}\` must be an absolute URL`)
		}
	}
}

const validateAccessRules = (accessRules: StreamAccessRule[] | undefined): void => {
	if (accessRules !== undefined && accessRules.length > 5) {
		fail('`playback.accessRules` supports at most 5 rules')
	}
}

/**
 * @description Validates Cloudflare options and fills defaults. Throws descriptive errors for
 * misconfiguration.
 */
export const resolveCloudflareOptions = (
	options: CloudflareStreamOptions,
): ResolvedCloudflareStreamOptions => {
	validateCredentials(options)
	const { directUploadMaxBytes, maxDurationSeconds } = resolveUploadLimits(options)
	validateSigningKey(options.signingKey)
	const scheduledDeletionDays = options.upload?.scheduledDeletionDays
	validateScheduledDeletion(scheduledDeletionDays)
	validateUrls(options)
	const accessRules = options.playback?.accessRules
	validateAccessRules(accessRules)

	return {
		accountId: options.accountId,
		analyticsToken: nonEmpty(options.analyticsToken),
		apiBaseUrl: options.apiBaseUrl,
		apiToken: options.apiToken,
		customerCode: nonEmpty(options.customerCode?.trim()),
		deliveryBaseUrl: trimBaseUrl(options.deliveryBaseUrl),
		fetch: options.fetch,
		id: options.id ?? 'cloudflare',
		label: options.label ?? 'Cloudflare Stream',
		playback: {
			accessRules,
			iframe: options.playback?.iframe,
			thumbnail: options.playback?.thumbnail,
		},
		signedPlayback: options.signedPlayback,
		signingKey: options.signingKey,
		upload: {
			allowedOrigins: options.upload?.allowedOrigins ?? [],
			directUploadMaxBytes,
			expiryMinutes: options.upload?.expiryMinutes ?? 360,
			maxDurationSeconds,
			scheduledDeletionDays,
			tusChunkSize: normalizeTusChunkSize(options.upload?.tusChunkSize ?? TUS_DEFAULT_CHUNK_SIZE),
			watermarkUID: nonEmpty(options.upload?.watermarkUID),
		},
		webhook: {
			secret: nonEmpty(options.webhook?.secret),
			toleranceSeconds: options.webhook?.toleranceSeconds ?? 300,
		},
	}
}

export { MAX_TOKEN_TTL_SECONDS } from './signing.js'
