import type { PayloadHandler, PayloadRequest } from 'payload'

import { isProviderError } from '../core/errors.js'
import type { DownloadType } from '../core/provider.js'
import type { StatsGranularity, StatsRangeName } from '../core/stats.js'
import { STATS_RANGES } from '../core/stats.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { hasCollectionAccess } from '../utils/access.js'
import { textOf } from '../utils/guards.js'
import { errorResponse, routeParam, searchParam } from '../utils/request.js'

const PKG = 'payload-video-streaming'

export const FORBIDDEN = 'You are not allowed to perform this action.'

export class HttpError extends Error {
	public readonly status: number

	public constructor(status: number, message: string) {
		super(message)
		this.name = 'HttpError'
		this.status = status
	}
}

export const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u

/** @description Whether a nullable string holds text (the truthiness check for strings). */
export const hasText = (value: null | string | undefined): value is string =>
	value !== undefined && value !== null && value !== ''

/** @description `''` (and nullish) as `undefined`. */
export const textOrUndefined = (value: null | string | undefined): string | undefined =>
	hasText(value) ? value : undefined

/** @description A thrown value's `status`, without assuming its shape. */
const thrownStatus = (error: unknown): unknown =>
	typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined

/** @description A thrown value's `message`, without assuming its shape. */
const thrownMessage = (error: unknown): unknown =>
	typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined

const providerStatus = (status: number): number => (status === 404 || status === 429 ? status : 502)

const errorToResponse = (error: unknown, req: PayloadRequest): Response => {
	if (error instanceof HttpError) {
		return errorResponse(error.status, error.message)
	}
	if (isProviderError(error)) {
		req.payload.logger.error({ error, msg: `[${PKG}] ${error.provider} API error` })
		return errorResponse(providerStatus(error.status), error.message, {
			provider: error.provider,
			providerErrors: error.details,
		})
	}
	if (error instanceof SyntaxError) {
		return errorResponse(400, 'Invalid JSON body')
	}
	const status = thrownStatus(error)
	if (typeof status === 'number' && status >= 400 && status < 600) {
		const message = thrownMessage(error)
		return errorResponse(status, typeof message === 'string' ? message : textOf(message))
	}
	req.payload.logger.error({ error, msg: `[${PKG}] endpoint error` })
	return errorResponse(500, 'Something went wrong')
}

/** @description Wraps a handler with consistent error → HTTP mapping. */
export const handle =
	(fn: (req: PayloadRequest) => Promise<Response>): PayloadHandler =>
	async (req) => {
		try {
			return await fn(req)
		} catch (error) {
			return errorToResponse(error, req)
		}
	}

const requireId = (req: PayloadRequest): string => {
	const id = routeParam(req, 'id')
	if (!hasText(id)) {
		throw new HttpError(400, 'Missing id')
	}
	return id
}

export const loadDoc = async (
	service: VideoService,
	req: PayloadRequest,
	id: string,
): Promise<VideoDoc> => {
	try {
		return await service.findDoc(id, req)
	} catch {
		throw new HttpError(404, 'Video not found')
	}
}

export const requireUploaded = (doc: VideoDoc): void => {
	if (!hasText(doc.assetId)) {
		throw new HttpError(409, 'This document has no video yet')
	}
}

/**
 * @description Loads a document and checks that the request may perform `operation` on it, plus an optional
 * plugin-level access function. Returns 404 for unreadable docs to avoid leaking existence.
 */
export const authorize = async (
	service: VideoService,
	req: PayloadRequest,
	operation: 'read' | 'update',
	extra?: 'manage' | 'playback' | 'stats' | 'upload',
): Promise<VideoDoc> => {
	const id = requireId(req)
	const slug = service.collectionSlug
	if (!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'read', req }))) {
		throw new HttpError(404, 'Video not found')
	}
	const doc = await loadDoc(service, req, id)
	if (
		operation === 'update' &&
		!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'update', req }))
	) {
		throw new HttpError(403, FORBIDDEN)
	}
	if (
		extra !== undefined &&
		!(await service.checkExtraAccess(service.options.access[extra], req, doc))
	) {
		throw new HttpError(403, FORBIDDEN)
	}
	return doc
}

/**
 * @description A document as the caller may see it: re-read with their access, so field-level
 * read access applies (the plugin's own writes bypass access). Callers who can't read it get its
 * id and status only.
 */
export const visibleDoc = async (
	service: VideoService,
	doc: VideoDoc,
	req: PayloadRequest,
): Promise<Partial<VideoDoc>> => {
	try {
		return await service.findDoc(doc.id, req, false)
	} catch {
		return { id: doc.id, status: doc.status }
	}
}

/** @description The provider of a document; 501 when the document's provider lacks `feature`. */
export const requireFeature = (
	service: VideoService,
	doc: VideoDoc,
	feature: string,
	supported: (p: ReturnType<VideoService['providerFor']>) => boolean,
): ReturnType<VideoService['providerFor']> => {
	const provider = service.providerFor(doc)
	service.providers.require(provider, feature, supported(provider))
	return provider
}

export const parseBoolean = (value: unknown): boolean | undefined =>
	value === undefined || value === null ? undefined : value === true || value === 'true'

export const optionalString = (value: unknown): string | undefined =>
	typeof value === 'string' && value !== '' ? value : undefined

/** @description An upload's `watermark`: an id, `null` (none) or undefined (the default). */
export const watermarkChoice = (value: unknown): null | number | string | undefined => {
	if (value === undefined || value === null) {
		return value
	}
	if ((typeof value !== 'string' && typeof value !== 'number') || value === '') {
		throw new HttpError(400, '`watermark` must be a watermark id, or null for none')
	}
	return value
}

/** @description The browser origin of a request, for providers that lock upload URLs to it. */
export const requestOrigin = (req: PayloadRequest): string | undefined =>
	textOrUndefined(req.headers.get('origin'))

const isRangeName = (value: string): value is StatsRangeName => value in STATS_RANGES

const isGranularity = (value: string | undefined): value is StatsGranularity =>
	value === 'day' || value === 'hour'

export const statsOptions = (
	req: PayloadRequest,
): {
	from: string | undefined
	granularity: StatsGranularity | undefined
	range: StatsRangeName | undefined
	refresh: boolean | undefined
	to: string | undefined
} => {
	const range = searchParam(req, 'range')
	const granularity = searchParam(req, 'granularity')
	if (hasText(range) && !isRangeName(range)) {
		throw new HttpError(400, `\`range\` must be one of ${Object.keys(STATS_RANGES).join(', ')}`)
	}
	if (hasText(granularity) && !isGranularity(granularity)) {
		throw new HttpError(400, '`granularity` must be `day` or `hour`')
	}
	return {
		from: textOrUndefined(searchParam(req, 'from')),
		granularity: isGranularity(granularity) ? granularity : undefined,
		range: hasText(range) && isRangeName(range) ? range : undefined,
		refresh: parseBoolean(searchParam(req, 'refresh')),
		to: textOrUndefined(searchParam(req, 'to')),
	}
}

export const noStore = { headers: { 'Cache-Control': 'private, no-store' } }

export const languageParam = (req: PayloadRequest): string => {
	const language = routeParam(req, 'language')
	if (!hasText(language) || !LANGUAGE_RE.test(language)) {
		throw new HttpError(400, 'Invalid language tag')
	}
	return language
}

export const trackId = (req: PayloadRequest): string => {
	const value = routeParam(req, 'trackId')
	if (!hasText(value) || !/^[\w-]{1,128}$/u.test(value)) {
		throw new HttpError(400, 'Invalid audio track id')
	}
	return value
}

export const downloadType = (value: unknown): DownloadType => {
	if (
		value === undefined ||
		value === null ||
		value === '' ||
		value === 'default' ||
		value === 'mp4'
	) {
		return 'default'
	}
	if (value === 'audio') {
		return 'audio'
	}
	throw new HttpError(400, 'Download type must be "default" or "audio"')
}
