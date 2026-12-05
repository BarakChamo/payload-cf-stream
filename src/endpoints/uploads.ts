import type { Endpoint, PayloadRequest } from 'payload'

import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { hasCollectionAccess, resolveCollectionAccess } from '../utils/access.js'
import { isTruthy, textOf } from '../utils/guards.js'
import { jsonResponse, readJsonBody, searchParam } from '../utils/request.js'
import {
	FORBIDDEN,
	handle,
	HttpError,
	loadDoc,
	optionalString,
	parseBoolean,
	requestOrigin,
	visibleDoc,
	watermarkChoice,
} from './shared.js'

type Body = Partial<Record<string, unknown>>

/** @description 400 for a `provider` that isn't configured. */
const checkProvider = (service: VideoService, provider: unknown): void => {
	if (
		provider !== undefined &&
		(typeof provider !== 'string' || !service.providers.has(provider))
	) {
		throw new HttpError(400, `Unknown provider "${textOf(provider)}"`)
	}
}

/** @description The create check plus `access.upload`, for new videos. */
const checkCreateAccess = async (service: VideoService, req: PayloadRequest): Promise<void> => {
	const slug = service.collectionSlug
	if (!(await hasCollectionAccess({ collectionSlug: slug, operation: 'create', req }))) {
		throw new HttpError(403, FORBIDDEN)
	}
	if (!(await service.checkExtraAccess(service.options.access.upload, req))) {
		throw new HttpError(403, FORBIDDEN)
	}
}

/** @description The document an upload replaces (after access checks), or undefined for a new one. */
const replacedDoc = async (
	service: VideoService,
	req: PayloadRequest,
	rawId: unknown,
): Promise<undefined | VideoDoc> => {
	if (rawId === undefined || rawId === null || rawId === '') {
		await checkCreateAccess(service, req)
		return undefined
	}
	const id = textOf(rawId)
	const slug = service.collectionSlug
	if (!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'update', req }))) {
		throw new HttpError(403, FORBIDDEN)
	}
	const replacing = await loadDoc(service, req, id)
	if (!(await service.checkExtraAccess(service.options.access.upload, req, replacing))) {
		throw new HttpError(403, FORBIDDEN)
	}
	return replacing
}

/** @description The upload's target document id, as sent (empty and null mean a new document). */
const uploadId = (rawId: unknown): number | string | undefined => {
	if (rawId === undefined || rawId === null || rawId === '') {
		return undefined
	}
	return typeof rawId === 'number' ? rawId : textOf(rawId)
}

const titleData = (title: unknown): undefined | { title: string } =>
	isTruthy(title) ? { title: textOf(title) } : undefined

const createUploadHandler = async (service: VideoService, req: PayloadRequest) => {
	const body: Body = await readJsonBody<Record<string, unknown>>(req)
	const size = Number(body.size)
	if (!Number.isFinite(size) || size <= 0) {
		throw new HttpError(400, '`size` (file size in bytes) is required')
	}
	checkProvider(service, body.provider)
	const replacing = await replacedDoc(service, req, body.id)
	await service.checkUploadRules({
		doc: replacing,
		filename: optionalString(body.filename),
		provider: optionalString(body.provider),
		req,
		size,
		type: optionalString(body.type),
	})
	const result = await service.createUpload({
		id: uploadId(body.id),
		data: titleData(body.title),
		filename: optionalString(body.filename),
		maxDurationSeconds: isTruthy(body.maxDurationSeconds)
			? Number(body.maxDurationSeconds)
			: undefined,
		origin: requestOrigin(req),
		provider: optionalString(body.provider),
		req,
		signedPlayback: parseBoolean(body.signedPlayback),
		size,
		watermark: watermarkChoice(body.watermark),
	})
	return jsonResponse(result, { status: 201 })
}

const importFromUrlHandler = async (service: VideoService, req: PayloadRequest) => {
	const body: Body = await readJsonBody<Record<string, unknown>>(req)
	const url = body.url
	if (typeof url !== 'string' || url === '') {
		throw new HttpError(400, '`url` is required')
	}
	checkProvider(service, body.provider)
	await checkCreateAccess(service, req)
	let parsedUrl: URL
	try {
		parsedUrl = new URL(url)
	} catch {
		throw new HttpError(400, '`url` must be a valid absolute URL')
	}
	if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
		throw new HttpError(400, '`url` must use http or https')
	}
	await service.checkUploadRules({ provider: optionalString(body.provider), req, url })
	const doc = await service.importFromUrl({
		data: titleData(body.title),
		provider: optionalString(body.provider),
		req,
		signedPlayback: parseBoolean(body.signedPlayback),
		url,
		watermark: watermarkChoice(body.watermark),
	})
	return jsonResponse({ doc: await visibleDoc(service, doc, req) }, { status: 201 })
}

/** @description Upload, import, watermark choices and the pending-sync sweep. */
export const uploadEndpoints = (
	service: VideoService,
): {
	createUpload: Endpoint
	importFromUrl: Endpoint
	syncPending: Endpoint
	watermarks: Endpoint
} => {
	const slug = service.collectionSlug

	const createUpload: Endpoint = {
		handler: handle(async (req) => createUploadHandler(service, req)),
		method: 'post',
		path: '/upload',
	}

	const importFromUrl: Endpoint = {
		handler: handle(async (req) => importFromUrlHandler(service, req)),
		method: 'post',
		path: '/import',
	}

	/** @description The watermarks uploaders may choose, for anyone who may create or update videos. */
	const watermarks: Endpoint = {
		handler: handle(async (req) => {
			const create = await resolveCollectionAccess({
				collectionSlug: slug,
				operation: 'create',
				req,
			})
			if (
				create === false &&
				(await resolveCollectionAccess({ collectionSlug: slug, operation: 'update', req })) ===
					false
			) {
				throw new HttpError(403, FORBIDDEN)
			}
			return jsonResponse(await service.listWatermarks(req), {
				headers: { 'Cache-Control': 'private, no-store' },
			})
		}),
		method: 'get',
		path: '/watermarks/options',
	}

	const syncPending: Endpoint = {
		handler: handle(async (req) => {
			// Only documents the caller may update (owner-style where constraints are respected).
			const access = await resolveCollectionAccess({
				collectionSlug: slug,
				operation: 'update',
				req,
			})
			if (access === false) {
				throw new HttpError(403, FORBIDDEN)
			}
			const limitParam = Number(searchParam(req, 'limit') ?? 50)
			const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 50
			return jsonResponse(
				await service.syncPending({ limit, req, where: access === true ? undefined : access }),
			)
		}),
		method: 'post',
		path: '/sync-pending',
	}

	return { createUpload, importFromUrl, syncPending, watermarks }
}
