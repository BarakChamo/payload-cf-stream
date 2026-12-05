import { createHmac } from 'node:crypto'

import type { Payload } from 'payload'

import { UnsupportedFeatureError } from '../core/errors.js'
import type {
	NeutralAsset,
	ProviderRef,
	StoredAsset,
	StoredPoster,
	VideoProvider,
} from '../core/provider.js'
import type { ProviderRegistry } from '../core/registry.js'
import type { VideoDoc } from '../types.js'

export { untyped } from '../utils/dynamicCollection.js'

export const PKG = 'payload-video-streaming'

/**
 * @description `req.context` flag that stops the plugin's beforeChange hook from pushing changes
 * back to the provider.
 */
export const SKIP_SYNC_CONTEXT_KEY = 'videoSkipSync'
/** @description Key used to store the service on `config.custom`. */
export const SERVICE_KEY = 'payloadVideoStreaming'

export type DocData = Partial<Omit<VideoDoc, 'id'>>

/** @description Default length of an animated poster, in seconds. */
const DEFAULT_CLIP_SECONDS = 3

export const DAY_MS = 24 * 60 * 60 * 1000

export const httpError = (status: number, message: string): Error =>
	Object.assign(new Error(message), { status })

/** @description A non-empty string (what `if (value)` meant for an optional string). */
export const filled = (value: null | string | undefined): value is string =>
	value !== undefined && value !== null && value !== ''

/** @description A number other than 0 and NaN (what `if (value)` meant for an optional number). */
export const nonZero = (value: null | number | undefined): value is number =>
	typeof value === 'number' && value !== 0 && !Number.isNaN(value)

/** @description An optional capability that is on (`false` and unset mean off). */
export const hasCapability = <T extends object>(
	capability: false | T | undefined,
): capability is T => capability !== undefined && capability !== false

/**
 * @description What calling a provider method that isn't there throws. For methods a capability
 * promises, so it doesn't happen with a valid provider.
 */
export const missingMethod = (name: string): never => {
	throw new TypeError(`provider.${name} is not a function`)
}

/**
 * @description The first non-empty string (what `a || b || c` meant for optional strings). The
 * values are evaluated up front, so pass only expressions without side effects.
 */
export const firstFilled = (...values: (null | string | undefined)[]): string | undefined => {
	for (const value of values) {
		if (filled(value)) {
			return value
		}
	}
	return undefined
}

/** @description A file name without its extension. */
export const withoutExtension = (name: string): string => name.replace(/\.[^.]+$/u, '')

/** @description The message of a thrown value: `err.message` when it has one, else `err` itself. */
export const errorMessage = (err: unknown): string => {
	const message: unknown =
		typeof err === 'object' && err !== null && 'message' in err ? err.message : undefined
	return String(message ?? err)
}

/** @description Ignores a rejected promise (best-effort clean-up). */
export const ignore = (): undefined => undefined

/**
 * @description Throws what `providers.require()` throws for a missing capability. Returns `never`
 * so the caller's check narrows the optional provider method it guards.
 */
export const unsupported = (
	providers: ProviderRegistry,
	provider: VideoProvider,
	feature: string,
): never => {
	providers.require(provider, feature, false)
	// Unreachable: require() throws when its check fails.
	throw new UnsupportedFeatureError(filled(provider.label) ? provider.label : provider.id, feature)
}

/**
 * @description The config's `serverURL` and API route. Typed as always
 * set, but partial configs (tests, custom setups) may leave them out.
 */
export const configUrls = (payload: Payload): { api: string; serverURL: string } => {
	const config: { routes?: { api?: string }; serverURL?: string } = payload.config
	return { api: config.routes?.api ?? '/api', serverURL: config.serverURL ?? '' }
}

/** @description A URL without trailing slashes. */
export const trimSlashes = (url: string): string => url.replace(/\/+$/u, '')

export const formatSize = (bytes: number): string => {
	const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit += 1
	}
	return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[unit] ?? ''}`
}

export const shorterOf = (a?: number, b?: number): number | undefined => {
	if (a === undefined) {
		return b
	}
	return b === undefined ? a : Math.min(a, b)
}

export const signature = (secret: string, scope: string, id: string, expires: number): string =>
	createHmac('sha256', secret).update(`${scope}:${id}:${expires}`).digest('base64url')

/**
 * @description Whether a file matches one of `allowedTypes` (MIME types, `type/*` wildcards or
 * `.ext` extensions).
 */
export const matchesAllowedType = (
	allowed: string[],
	file: { filename?: string; type?: string },
): boolean => {
	const type = file.type?.toLowerCase().split(';')[0]?.trim()
	const name = file.filename?.toLowerCase()
	return allowed.some((rule) => {
		if (rule.startsWith('.')) {
			return name?.endsWith(rule) === true
		}
		if (rule.endsWith('/*')) {
			return type?.startsWith(rule.slice(0, -1)) === true
		}
		return type === rule
	})
}

const OPTIONAL_ASSET_FIELDS = [
	'allowedOrigins',
	'creator',
	'duration',
	'height',
	'playbackId',
	'progress',
	'providerData',
	'readyAt',
	'signedPlayback',
	'size',
	'thumbnailTime',
	'uploadedAt',
	'width',
] as const satisfies readonly (keyof NeutralAsset & keyof DocData)[]

/**
 * @description Maps a neutral asset onto document fields. Fields the provider doesn't report are
 * left untouched.
 */
export const assetToDocData = (providerId: string, asset: NeutralAsset): DocData => {
	// Typed as a boolean, but custom providers may leave it out.
	const ready: unknown = asset.readyToStream
	const data: DocData = {
		assetId: asset.assetId,
		error: { code: asset.error?.code ?? null, message: asset.error?.message ?? null },
		lastSyncedAt: new Date().toISOString(),
		provider: providerId,
		readyToStream: Boolean(ready),
		status: asset.status,
	}
	const fields: Record<string, unknown> = data
	for (const key of OPTIONAL_ASSET_FIELDS) {
		if (asset[key] !== undefined) {
			fields[key] = asset[key]
		}
	}
	return data
}

export const refOf = (doc: Pick<VideoDoc, 'assetId' | 'playbackId' | 'uploadId'>): ProviderRef => ({
	assetId: doc.assetId ?? null,
	playbackId: doc.playbackId ?? null,
	uploadId: doc.uploadId ?? null,
})

/** @description The poster a document asks for, in the form providers take. */
export const storedPoster = (doc: Pick<VideoDoc, 'poster' | 'thumbnailTime'>): StoredPoster => {
	const poster = doc.poster
	if (poster?.mode === 'image' && filled(poster.imageUrl)) {
		return { imageUrl: poster.imageUrl, mode: 'image' }
	}
	if (poster?.mode === 'animated') {
		const start = poster.clipStart ?? doc.thumbnailTime ?? 0
		return {
			clip: {
				duration: nonZero(poster.clipDuration) ? poster.clipDuration : DEFAULT_CLIP_SECONDS,
				start: Math.max(0, start),
			},
			mode: 'animated',
		}
	}
	return { choice: poster?.choice ?? null, mode: 'frame', time: doc.thumbnailTime ?? null }
}

/**
 * @description A document's asset (`assetId`, which callers check first) in the form providers
 * take.
 */
export const storedAsset = (doc: VideoDoc, assetId: string): StoredAsset => ({
	assetId,
	downloads: doc.downloads ?? null,
	duration: doc.duration ?? null,
	height: doc.height ?? null,
	playbackId: doc.playbackId ?? null,
	poster: storedPoster(doc),
	providerData: doc.providerData ?? null,
	signedPlayback: Boolean(doc.signedPlayback),
	width: doc.width ?? null,
})

export const docTitle = (doc: Pick<VideoDoc, 'title'> | undefined): string | undefined =>
	filled(doc?.title) ? doc.title : undefined
