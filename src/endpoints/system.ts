import type { Endpoint } from 'payload'

import type { VideoService } from '../service.js'
import { hasCollectionAccess, resolveCollectionAccess } from '../utils/access.js'
import { jsonResponse, readRawBody, routeParam, searchParam } from '../utils/request.js'
import { FORBIDDEN, handle, HttpError } from './shared.js'

/** @description Endpoints authenticated by signatures (webhooks, storyboards, caption sources). */
export const signedEndpoints = (
	service: VideoService,
): { captionSource: Endpoint; storyboard: Endpoint; webhook: Endpoint } => {
	const webhook: Endpoint = {
		// Providers authenticate with a signature, not a Payload session.
		...({ disableAuth: true } as Partial<Endpoint>),
		handler: handle(async (req) => {
			const providerId = routeParam(req, 'provider') ?? ''
			const rawBody = await readRawBody(req)
			const { matched } = await service.handleWebhook(
				providerId,
				{ headers: req.headers, rawBody },
				req,
			)
			return jsonResponse({ matched, ok: true })
		}),
		method: 'post',
		path: '/webhook/:provider',
	}

	/**
	 * @description Generated storyboards (WebVTT thumbnail tracks). Authenticated by their signature,
	 * like the video URLs.
	 */
	const storyboard: Endpoint = {
		...({ disableAuth: true } as Partial<Endpoint>),
		handler: handle(async (req) => {
			const file = routeParam(req, 'file') ?? ''
			const text = await service.readStoryboard(
				{
					expires: searchParam(req, 'expires'),
					id: decodeURIComponent(file.replace(/\.vtt$/u, '')),
					sig: searchParam(req, 'sig'),
				},
				req,
			)
			if (text === null) {
				throw new HttpError(404, 'Not found')
			}
			return new Response(text, {
				headers: {
					'Cache-Control': 'private, max-age=300',
					'Content-Type': 'text/vtt; charset=utf-8',
				},
			})
		}),
		method: 'get',
		path: '/storyboard/:file',
	}

	/**
	 * @description Caption files published for providers that fetch them by URL (Mux). Authenticated
	 * by its signature.
	 */
	const captionSource: Endpoint = {
		...({ disableAuth: true } as Partial<Endpoint>),
		handler: handle(async (req) => {
			const file = routeParam(req, 'file') ?? ''
			const text = await service.readCaptionSource(
				{
					expires: searchParam(req, 'expires'),
					id: file.replace(/\.vtt$/u, ''),
					sig: searchParam(req, 'sig'),
				},
				req,
			)
			if (text === null) {
				throw new HttpError(404, 'Not found')
			}
			return new Response(text, {
				headers: {
					'Cache-Control': 'private, no-store',
					'Content-Type': 'text/vtt; charset=utf-8',
				},
			})
		}),
		method: 'get',
		path: '/caption-source/:file',
	}

	return { captionSource, storyboard, webhook }
}

/**
 * @description Webhook setup and health per provider, for the admin and monitoring. Unrestricted
 * `update` access only.
 */
export const webhookStatusEndpoint = (service: VideoService): Endpoint => ({
	handler: handle(async (req) => {
		const access = await resolveCollectionAccess({
			collectionSlug: service.collectionSlug,
			operation: 'update',
			req,
		})
		if (access !== true) {
			throw new HttpError(403, FORBIDDEN)
		}
		return jsonResponse(
			{ providers: await service.webhookStatus(req) },
			{ headers: { 'Cache-Control': 'private, no-store' } },
		)
	}),
	method: 'get',
	path: '/webhooks/status',
})

/** @description Extra endpoints contributed by providers, e.g. /providers/cloudflare/… */
export const providerEndpoints = (service: VideoService): Endpoint[] =>
	service.providers.all.flatMap((provider) =>
		(provider.endpoints ?? []).map((endpoint): Endpoint => ({
			handler: handle(async (req) => {
				const operation = endpoint.access ?? 'update'
				if (
					operation !== 'public' &&
					!(await hasCollectionAccess({ collectionSlug: service.collectionSlug, operation, req }))
				) {
					throw new HttpError(req.user ? 403 : 401, FORBIDDEN)
				}
				return endpoint.handler(req)
			}),
			method: endpoint.method,
			path: `/providers/${provider.id}${endpoint.path.startsWith('/') ? '' : '/'}${endpoint.path}`,
		})),
	)
