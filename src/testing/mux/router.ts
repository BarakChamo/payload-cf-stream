/** @description Dispatches a request to the fake's routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'

import { routeApi } from './apiRoutes.js'
import { CONTROL_ROUTES } from './controlRoutes.js'
import { DELIVERY_ROUTES } from './delivery.js'
import { CORS } from './http.js'
import type { MuxHandler } from './http.js'
import type { MuxState } from './state.js'
import { directUpload } from './upload.js'

/** @description Routes tried first: test controls and direct-upload URLs. */
const FIRST_ROUTES: readonly MuxHandler[] = [...CONTROL_ROUTES, directUpload]
/** @description For GET requests, delivery comes before the API. */
const GET_ROUTES: readonly MuxHandler[] = [...FIRST_ROUTES, ...DELIVERY_ROUTES, routeApi]
const OTHER_ROUTES: readonly MuxHandler[] = [...FIRST_ROUTES, routeApi]

export const routeRequest = async (
	state: MuxState,
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> => {
	const url = new URL(req.url ?? '/', state.baseUrl === '' ? 'http://127.0.0.1' : state.baseUrl)
	const method = (req.method ?? 'GET').toUpperCase()
	state.requests.push({ method, path: `${url.pathname}${url.search}` })
	if (method === 'OPTIONS') {
		res.writeHead(204, CORS)
		res.end()
		return
	}
	for (const handler of method === 'GET' ? GET_ROUTES : OTHER_ROUTES) {
		if (await handler({ method, req, res, state, url })) {
			return
		}
	}
}
