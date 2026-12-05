/** @description The Stream API (`/client/v4/accounts/:accountId/stream/…`). */
import { isRecord, readBody, sendJson } from '../shared/http.js'
import { ACCOUNT_ROUTES } from './accountRoutes.js'
import { failure } from './http.js'
import type { CloudflareApiRoute, CloudflareHandler } from './http.js'
import { routeVideo } from './videoRoutes.js'

const parseBody = (contentType: string, rawBody: Buffer): Record<string, unknown> => {
	if (!contentType.includes('application/json') || rawBody.length === 0) {
		return {}
	}
	const parsed: unknown = JSON.parse(rawBody.toString('utf8'))
	return isRecord(parsed) ? parsed : {}
}

/** @description Every other request: the API, or Cloudflare's 404 for paths it can't route. */
export const routeApi: CloudflareHandler = async (route) => {
	const { req, res, state, url } = route
	const prefix = `/client/v4/accounts/${state.accountId}/stream`
	if (!url.pathname.startsWith(prefix)) {
		sendJson(res, 404, failure(7003, 'Could not route to the requested resource'))
		return true
	}
	if (req.headers.authorization !== `Bearer ${state.apiToken}`) {
		sendJson(res, 403, failure(10_002, 'Authorization Failure'))
		return true
	}
	const rawBody = await readBody(req)
	const contentType = req.headers['content-type'] ?? ''
	const api: CloudflareApiRoute = {
		...route,
		body: parseBody(contentType, rawBody),
		contentType,
		rawBody,
		segments: url.pathname
			.slice(prefix.length)
			.split('/')
			.filter((s) => s !== ''),
	}
	if (!ACCOUNT_ROUTES.some((handler) => handler(api))) {
		routeVideo(api)
	}
	return true
}
