/** @description Dispatches a request to the fake's routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'

import { routeApi } from './apiRoutes.js'
import { CONTROL_ROUTES } from './controlRoutes.js'
import { DELIVERY_ROUTES } from './deliveryRoutes.js'
import { GRAPHQL_ROUTES } from './graphql.js'
import { CORS } from './http.js'
import type { CloudflareHandler } from './http.js'
import type { CloudflareState } from './state.js'
import { UPLOAD_ROUTES } from './uploadRoutes.js'

/** @description Every route, in the order they are tried. The API (and its 404) comes last. */
const ROUTES: readonly CloudflareHandler[] = [
	...CONTROL_ROUTES,
	...UPLOAD_ROUTES,
	...DELIVERY_ROUTES,
	...GRAPHQL_ROUTES,
	routeApi,
]

export const routeRequest = async (
	state: CloudflareState,
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> => {
	const url = new URL(req.url ?? '/', state.baseUrl)
	const method = (req.method ?? 'GET').toUpperCase()
	state.requests.push({ method, path: `${url.pathname}${url.search}` })
	if (method === 'OPTIONS') {
		res.writeHead(204, { ...CORS, 'tus-resumable': '1.0.0' })
		res.end()
		return
	}
	for (const handler of ROUTES) {
		if (await handler({ method, req, res, state, url })) {
			return
		}
	}
}
