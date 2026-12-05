import { isAbsoluteUrl, isOptionsObject, nonEmpty } from '../optionHelpers.js'
import { BUNNY_API_BASE_URL } from './client.js'
import type { BunnyIframeOptions } from './urls.js'
import { BUNNY_EMBED_BASE_URL } from './urls.js'

export interface BunnyStreamOptions {
	/** @description Defaults to https://video.bunnycdn.com. Override for tests or proxies. */
	apiBaseUrl?: string
	/** @description The video library's API key (Stream → your library → API). Never sent to browsers. */
	apiKey: string
	/**
	 * @description The library's CDN hostname (Stream → your library → API → "CDN Hostname"), e.g.
	 * `vz-12345678-abc.b-cdn.net`, or a full base URL (`https://video.example.com`) for a custom
	 * hostname.
	 */
	cdnHostname: string
	/**
	 * @description CDN token authentication key of the library's pull zone. Set it exactly when token
	 * authentication is enabled on that pull zone: HLS, thumbnails, previews and MP4 files then get
	 * signed URLs. It's usually the same key as `embedTokenKey` (the library's token authentication
	 * key).
	 */
	cdnTokenKey?: string
	/** @description Put new videos in this collection (its GUID). */
	collectionId?: string
	/** @description Default `https://player.mediadelivery.net`. Override for tests. */
	embedBaseUrl?: string
	/**
	 * @description The library's embed view token authentication key (Stream → your library →
	 * Security). Set it exactly when "Embed view token authentication" is enabled: the iframe player
	 * then gets signed URLs.
	 */
	embedTokenKey?: string
	/** @description Custom fetch (mainly for tests). */
	fetch?: typeof fetch
	/**
	 * @description Provider id stored on documents. Default `bunny`. Set it when you configure two
	 * libraries.
	 */
	id?: string
	/** @description Admin label. Default `Bunny Stream`. */
	label?: string
	/** @description The video library id (a number). */
	libraryId: number | string
	/** @description Playback defaults. */
	playback?: {
		/**
		 * @description Default iframe player options. `autoplay` defaults to false (Bunny's player
		 * autoplays otherwise).
		 */
		iframe?: BunnyIframeOptions
		/**
		 * @description Sign `token_ignore_params=true`, so players may add query parameters (CMCD…).
		 * Default true.
		 */
		ignoreTokenParams?: boolean
		/** @description Lock signed CDN URLs to these countries (comma-separated ISO codes). */
		tokenCountries?: string
	}
	/** @description Upload defaults. */
	upload?: {
		/**
		 * @description Tus chunk size in bytes. Default: none (one request per upload, resumable on
		 * failure).
		 */
		tusChunkSize?: number
		/** @description Default `${apiBaseUrl}/tusupload`. */
		tusEndpoint?: string
		/**
		 * @description How long the browser's upload signature stays valid, in seconds. Default 86400
		 * (24h), min 3600.
		 */
		tusSignatureTtlSeconds?: number
	}
	/**
	 * @description Webhook verification. Without a secret the provider's webhook endpoint is
	 * disabled.
	 */
	webhook?: {
		/**
		 * @description The library's Read-Only API key, which Bunny uses to sign webhooks. Rotating it
		 * fails retries of earlier notifications, which are signed with the new key.
		 */
		secret?: string
		/**
		 * @description Reject notifications whose `Timestamp` is older than this many seconds. Default
		 * 21600 (6h, longer than Bunny's retries). 0 disables.
		 */
		toleranceSeconds?: number
	}
	/** @description Shorthand for `webhook.secret`. */
	webhookSecret?: string
	/**
	 * @description Signed playback for every video in the library. On Bunny it's the library's token
	 * authentication (Stream → your library → Security), so set this to match it, with the token
	 * keys: `embedTokenKey` for the player, `cdnTokenKey` for HLS, thumbnails and files. Default: on
	 * when a token key is set. Env: `BUNNY_STREAM_SIGNED_PLAYBACK`.
	 */
	signedPlayback?: boolean
}

export interface ResolvedBunnyStreamOptions {
	apiBaseUrl: string
	apiKey: string
	cdnBaseUrl: string
	cdnTokenKey?: string
	collectionId?: string
	embedBaseUrl: string
	embedTokenKey?: string
	signedPlayback: boolean
	fetch?: typeof fetch
	id: string
	label: string
	libraryId: string
	playback: { iframe: BunnyIframeOptions; ignoreTokenParams: boolean; tokenCountries?: string }
	upload: { tusChunkSize?: number; tusEndpoint: string; tusSignatureTtlSeconds: number }
	webhook: { secret?: string; toleranceSeconds: number }
}

const fail = (message: string): never => {
	throw new Error(`[payload-video-streaming] bunnyStream: ${message}`)
}

/** @description `vz-xxx.b-cdn.net` or a full URL → base URL without a trailing slash. */
const cdnBaseUrl = (hostname: string): string => {
	const value = hostname.trim().replace(/\/+$/u, '')
	return /^https?:\/\//iu.test(value) ? value : `https://${value}`
}

const resolveLibraryId = (options: BunnyStreamOptions): string => {
	// Typed as a string, but JavaScript callers (and env parsing) may pass a number.
	const raw: unknown = options.libraryId
	const libraryId = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : ''
	if (libraryId === '') {
		fail('`libraryId` is required (your Stream video library id).')
	}
	if (!/^\d+$/u.test(libraryId)) {
		fail('`libraryId` must be the numeric id of your video library.')
	}
	return libraryId
}

interface BunnyUrls {
	apiBaseUrl: string
	cdnBaseUrl: string
	embedBaseUrl: string
}

const resolveUrls = (options: BunnyStreamOptions): BunnyUrls => {
	const urls: BunnyUrls = {
		apiBaseUrl: (nonEmpty(options.apiBaseUrl) ?? BUNNY_API_BASE_URL).replace(/\/+$/u, ''),
		cdnBaseUrl: cdnBaseUrl(options.cdnHostname),
		embedBaseUrl: (nonEmpty(options.embedBaseUrl) ?? BUNNY_EMBED_BASE_URL).replace(/\/+$/u, ''),
	}
	const checks: [string, string][] = [
		['apiBaseUrl', urls.apiBaseUrl],
		['cdnHostname', urls.cdnBaseUrl],
		['embedBaseUrl', urls.embedBaseUrl],
	]
	const tusEndpoint = nonEmpty(options.upload?.tusEndpoint)
	if (tusEndpoint !== undefined) {
		checks.push(['upload.tusEndpoint', tusEndpoint])
	}
	for (const [key, value] of checks) {
		if (!isAbsoluteUrl(value)) {
			fail(`\`${key}\` must be a hostname or an absolute URL`)
		}
	}
	return urls
}

const validateRequired = (options: BunnyStreamOptions): void => {
	if (!isOptionsObject(options)) {
		fail('options are required')
	}
}

const validateCredentials = (options: BunnyStreamOptions): void => {
	if (!options.apiKey) {
		fail("`apiKey` is required (the video library's API key).")
	}
	if (!options.cdnHostname) {
		fail("`cdnHostname` is required (the library's CDN hostname, e.g. vz-12345678-abc.b-cdn.net).")
	}
}

interface BunnyNumbers {
	chunk: number | undefined
	tolerance: number
	ttl: number
}

const resolveNumbers = (options: BunnyStreamOptions): BunnyNumbers => {
	const ttl = options.upload?.tusSignatureTtlSeconds ?? 86_400
	if (!(ttl >= 3600)) {
		fail('`upload.tusSignatureTtlSeconds` must be at least 3600 (Bunny requires an hour or more)')
	}
	const chunk = options.upload?.tusChunkSize
	if (chunk !== undefined && !(chunk > 0)) {
		fail('`upload.tusChunkSize` must be a positive number of bytes')
	}
	const tolerance = options.webhook?.toleranceSeconds ?? 21_600
	if (!(tolerance >= 0)) {
		fail('`webhook.toleranceSeconds` must be 0 or more')
	}
	return { chunk, tolerance, ttl }
}

const resolveHasTokenKey = (options: BunnyStreamOptions): boolean => {
	const hasTokenKey =
		nonEmpty(options.embedTokenKey) !== undefined || nonEmpty(options.cdnTokenKey) !== undefined
	if (options.signedPlayback === true && !hasTokenKey) {
		fail(
			"`signedPlayback` needs the library's token keys: `embedTokenKey` and/or `cdnTokenKey` (BUNNY_STREAM_TOKEN_KEY, BUNNY_CDN_TOKEN_KEY)",
		)
	}
	return hasTokenKey
}

/**
 * @description Validates Bunny options and fills defaults. Throws descriptive errors for
 * misconfiguration.
 */
export const resolveBunnyOptions = (options: BunnyStreamOptions): ResolvedBunnyStreamOptions => {
	validateRequired(options)
	const libraryId = resolveLibraryId(options)
	validateCredentials(options)
	const urls = resolveUrls(options)
	const { chunk, tolerance, ttl } = resolveNumbers(options)
	const hasTokenKey = resolveHasTokenKey(options)
	return {
		apiBaseUrl: urls.apiBaseUrl,
		apiKey: options.apiKey,
		cdnBaseUrl: urls.cdnBaseUrl,
		cdnTokenKey: nonEmpty(options.cdnTokenKey),
		collectionId: nonEmpty(options.collectionId),
		embedBaseUrl: urls.embedBaseUrl,
		embedTokenKey: nonEmpty(options.embedTokenKey),
		signedPlayback: options.signedPlayback ?? hasTokenKey,
		fetch: options.fetch,
		id: options.id ?? 'bunny',
		label: options.label ?? 'Bunny Stream',
		libraryId,
		playback: {
			iframe: { autoplay: false, ...options.playback?.iframe },
			ignoreTokenParams: options.playback?.ignoreTokenParams ?? true,
			tokenCountries: nonEmpty(options.playback?.tokenCountries),
		},
		upload: {
			tusChunkSize: chunk,
			tusEndpoint: nonEmpty(options.upload?.tusEndpoint) ?? `${urls.apiBaseUrl}/tusupload`,
			tusSignatureTtlSeconds: ttl,
		},
		webhook: {
			secret: nonEmpty(options.webhook?.secret) ?? nonEmpty(options.webhookSecret),
			toleranceSeconds: tolerance,
		},
	}
}
