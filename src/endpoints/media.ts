import type { Endpoint, PayloadRequest } from 'payload'

import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { jsonResponse, readJsonBody, routeParam } from '../utils/request.js'
import {
	authorize,
	downloadType,
	handle,
	HttpError,
	LANGUAGE_RE,
	optionalString,
	requireFeature,
	requireUploaded,
	trackId,
} from './shared.js'

type AudioPatch = Parameters<VideoService['updateAudioTrack']>[2]

const isAudioPatch = (
	body: Partial<Record<string, unknown>>,
): body is AudioPatch & Partial<Record<string, unknown>> =>
	(body.label === undefined || typeof body.label === 'string') &&
	// `default: false` passes through: the service answers it with its own 400.
	(body.default === undefined || typeof body.default === 'boolean')

/**
 * @description Audio track endpoints: `read` lists, changes need update access and
 * `access.manage`, like captions.
 */
export const audioEndpoints = (service: VideoService): Endpoint[] => {
	const audioEndpoint = (
		method: Endpoint['method'],
		path: string,
		fn: (doc: VideoDoc, req: PayloadRequest) => Promise<Response>,
	): Endpoint => ({
		handler: handle(async (req) => {
			const doc = await authorize(
				service,
				req,
				method === 'get' ? 'read' : 'update',
				method === 'get' ? undefined : 'manage',
			)
			requireUploaded(doc)
			requireFeature(service, doc, 'audio tracks', (p) => service.audioTracksEnabled(p))
			return fn(doc, req)
		}),
		method,
		path: `/:id/audio-tracks${path}`,
	})
	return [
		audioEndpoint('get', '', async (doc, req) =>
			jsonResponse({ audioTracks: await service.syncAudioTracks(doc, req) }),
		),
		audioEndpoint('post', '', async (doc, req) => {
			const { label, language, source, url } = await readJsonBody<Record<string, unknown>>(req)
			if (typeof label !== 'string') {
				throw new HttpError(400, '`label` is required')
			}
			if (language !== undefined && (typeof language !== 'string' || !LANGUAGE_RE.test(language))) {
				throw new HttpError(400, 'Invalid language tag')
			}
			const file = typeof source === 'number' || typeof source === 'string' ? source : undefined
			return jsonResponse(
				await service.addAudioTrack(
					doc,
					{ label, language, source: file, url: optionalString(url) },
					req,
				),
				{ status: 201 },
			)
		}),
		audioEndpoint('patch', '/:trackId', async (doc, req) => {
			const body = await readJsonBody<Record<string, unknown>>(req)
			if (!isAudioPatch(body)) {
				throw new HttpError(400, '`label` must be a string and `default` true')
			}
			return jsonResponse(await service.updateAudioTrack(doc, trackId(req), body, req))
		}),
		audioEndpoint('delete', '/:trackId', async (doc, req) =>
			jsonResponse({ audioTracks: await service.deleteAudioTrack(doc, trackId(req), req) }),
		),
	]
}

/** @description Listing, creating and deleting a video's static downloads. */
export const downloadEndpoints = (service: VideoService): Endpoint[] => {
	const getDownloads: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'read')
			requireUploaded(doc)
			requireFeature(service, doc, 'managing downloads', (p) => Boolean(p.downloads))
			const downloads = await service.syncDownloads(doc, req)
			return jsonResponse({ downloads })
		}),
		method: 'get',
		path: '/:id/downloads',
	}

	const createDownload: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'update', 'manage')
			requireUploaded(doc)
			const provider = requireFeature(service, doc, 'managing downloads', (p) =>
				Boolean(p.downloads),
			)
			const body = await readJsonBody<{ type: string }>(req)
			const type = downloadType(body.type)
			const caps = provider.capabilities.downloads
			service.providers.require(
				provider,
				`${type} downloads`,
				caps !== false && caps.types.includes(type),
			)
			const downloads = await service.createDownload(doc, type, req)
			return jsonResponse({ downloads }, { status: 201 })
		}),
		method: 'post',
		path: '/:id/downloads',
	}

	const deleteDownload: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'update', 'manage')
			requireUploaded(doc)
			requireFeature(service, doc, 'managing downloads', (p) => Boolean(p.downloads))
			const downloads = await service.deleteDownload(
				doc,
				downloadType(routeParam(req, 'type')),
				req,
			)
			return jsonResponse({ downloads })
		}),
		method: 'delete',
		path: '/:id/downloads/:type',
	}

	return [getDownloads, createDownload, deleteDownload]
}
