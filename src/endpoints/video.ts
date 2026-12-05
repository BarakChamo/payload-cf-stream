import type { Endpoint } from 'payload'

import type { VideoService } from '../service.js'
import { resolveCollectionAccess } from '../utils/access.js'
import { jsonResponse, searchParam } from '../utils/request.js'
import {
	authorize,
	FORBIDDEN,
	handle,
	hasText,
	HttpError,
	noStore,
	parseBoolean,
	requireUploaded,
	statsOptions,
	textOrUndefined,
	visibleDoc,
} from './shared.js'

/** @description Playback, poster choices and sync for one video. */
export const videoEndpoints = (
	service: VideoService,
): { playback: Endpoint; posterChoices: Endpoint; sync: Endpoint } => {
	const playback: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'read', 'playback')
			requireUploaded(doc)
			const expiresInParam = searchParam(req, 'expiresIn')
			const expiresIn = hasText(expiresInParam) ? Number(expiresInParam) : undefined
			if (expiresIn !== undefined && !(expiresIn > 0)) {
				throw new HttpError(400, '`expiresIn` must be a positive number of seconds')
			}
			const result = await service.getPlayback(doc, {
				downloadable: parseBoolean(searchParam(req, 'downloadable')),
				expiresIn,
				req,
			})
			return jsonResponse(result, { headers: { 'Cache-Control': 'private, no-store' } })
		}),
		method: 'get',
		path: '/:id/playback',
	}

	/** @description The generated thumbnails editors can choose as a poster (Bunny). */
	const posterChoices: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'read')
			return jsonResponse(
				{ choices: service.posterChoices(doc) },
				{ headers: { 'Cache-Control': 'private, no-store' } },
			)
		}),
		method: 'get',
		path: '/:id/poster-choices',
	}

	const sync: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'update', 'manage')
			if (!hasText(doc.assetId) && !hasText(doc.uploadId)) {
				return jsonResponse({ doc: await visibleDoc(service, doc, req) })
			}
			const updated = await service.sync(doc.id, req)
			return jsonResponse({ doc: await visibleDoc(service, updated, req) })
		}),
		method: 'post',
		path: '/:id/sync',
	}

	return { playback, posterChoices, sync }
}

/** @description Viewing stats for one video and for a provider's library. */
export const statsEndpoints = (
	service: VideoService,
): { libraryStats: Endpoint; videoStats: Endpoint } => {
	/**
	 * @description One video's viewing stats. Needs `access.stats`, or else update access to the
	 * video.
	 */
	const videoStats: Endpoint = {
		handler: handle(async (req) => {
			const custom = service.options.access.stats
			const doc = await authorize(
				service,
				req,
				custom ? 'read' : 'update',
				custom ? 'stats' : undefined,
			)
			requireUploaded(doc)
			return jsonResponse(await service.stats(doc, statsOptions(req), req), noStore)
		}),
		method: 'get',
		path: '/:id/stats',
	}

	/**
	 * @description A provider's library-wide stats (`?provider=`). Needs `access.stats`, or else
	 * unrestricted update access.
	 */
	const libraryStats: Endpoint = {
		handler: handle(async (req) => {
			const custom = service.options.access.stats
			const allowed = custom
				? await service.checkExtraAccess(custom, req)
				: (await resolveCollectionAccess({
						collectionSlug: service.collectionSlug,
						operation: 'update',
						req,
					})) === true
			if (!allowed) {
				throw new HttpError(req.user ? 403 : 401, FORBIDDEN)
			}
			const provider = textOrUndefined(searchParam(req, 'provider'))
			return jsonResponse(
				await service.libraryStats({ ...statsOptions(req), provider }, req),
				noStore,
			)
		}),
		method: 'get',
		path: '/stats/library',
	}

	return { libraryStats, videoStats }
}
