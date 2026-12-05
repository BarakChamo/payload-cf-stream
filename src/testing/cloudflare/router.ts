/** @description Dispatches a request to the fake's routes. */
import type { IncomingMessage, ServerResponse } from 'node:http'

import { dispatchRoutes } from '../shared/http.js'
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
	await dispatchRoutes(ROUTES, CORS, state, req, res)
}
