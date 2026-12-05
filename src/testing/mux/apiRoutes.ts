/** @description The Mux API: `/system/v1/…` (signing keys) and `/video/v1/…`, plus Mux Data. */
import { isRecord, readBody, sendJson } from '../shared/http.js'
import { routeAssets } from './assetRoutes.js'
import { routeData } from './data.js'
import { newId, sendError, sendInvalid, sendNoContent, sendNotFound } from './http.js'
import type { MuxApiHandler, MuxApiRoute, MuxHandler, MuxRoute } from './http.js'
import { publicUpload } from './state.js'
import type { FakeUpload } from './types.js'
import { invalidOverlay, isNewAssetSettings } from './validation.js'

/** @description `/system/v1/signing-keys[/:id]`. */
const routeSystem = ({ method, res, segments, state }: MuxApiRoute): void => {
	const [first, second] = segments
	if (first === 'signing-keys') {
		if (method === 'POST' && second === undefined) {
			const { keyId, privateKey } = state.createSigningKey()
			const createdAt = String(Math.floor(Date.now() / 1000))
			sendJson(res, 201, { data: { created_at: createdAt, id: keyId, private_key: privateKey } })
			return
		}
		if (method === 'GET' && second === undefined) {
			const data = [...state.keys.keys()].map((id) => ({ created_at: '0', id }))
			sendJson(res, 200, { data })
			return
		}
		if (method === 'DELETE' && second !== undefined) {
			state.keys.delete(second)
			sendNoContent(res)
			return
		}
	}
	sendNotFound(res)
}

/** @description `POST /video/v1/uploads`: a direct upload URL. */
const createUpload = ({ body, res, state }: MuxApiRoute): void => {
	const { cors_origin: corsOrigin } = body
	if (typeof corsOrigin !== 'string' || corsOrigin === '') {
		sendInvalid(res, 'cors_origin is required')
		return
	}
	const settings = body.new_asset_settings ?? {}
	const invalid = invalidOverlay(isRecord(settings) ? settings.inputs : undefined)
	if (invalid !== null) {
		sendInvalid(res, invalid)
		return
	}
	if (!isNewAssetSettings(settings)) {
		sendInvalid(res, 'new_asset_settings is invalid')
		return
	}
	const id = newId()
	const test = Boolean(body.test)
	const upload: FakeUpload = {
		cors_origin: corsOrigin,
		id,
		new_asset_settings: settings,
		received: 0,
		status: 'waiting',
		...(test ? { test: true } : {}),
		timeout: typeof body.timeout === 'number' ? body.timeout : 3600,
		url: `${state.baseUrl}/upload/${id}`,
	}
	state.uploads.set(id, upload)
	sendJson(res, 201, { data: publicUpload(upload) })
}

/** @description `/video/v1/uploads[/:id[/cancel]]`. */
const uploads: MuxApiHandler = (route) => {
	const { method, res, segments, state } = route
	const [first, second, third] = segments
	if (first !== 'uploads') {
		return false
	}
	if (second === undefined && method === 'POST') {
		createUpload(route)
		return true
	}
	const upload = second === undefined ? undefined : state.uploads.get(second)
	if (!upload) {
		return sendNotFound(res, 'Upload not found')
	}
	if (third === undefined && method === 'GET') {
		sendJson(res, 200, { data: publicUpload(upload) })
		return true
	}
	if (third === 'cancel' && method === 'PUT') {
		if (upload.status !== 'waiting') {
			return sendInvalid(res, `Upload is ${upload.status}`)
		}
		upload.status = 'cancelled'
		sendJson(res, 200, { data: publicUpload(upload) })
		return true
	}
	return sendNotFound(res)
}

/** @description Parses a JSON body; null (after answering 400) when it isn't JSON. */
const parseBody = (route: MuxRoute, raw: Buffer): null | Record<string, unknown> => {
	if (raw.length === 0) {
		return {}
	}
	try {
		const parsed: unknown = JSON.parse(raw.toString('utf8'))
		return isRecord(parsed) ? parsed : {}
	} catch {
		sendError(route.res, 400, 'invalid_parameters', 'Invalid JSON')
		return null
	}
}

/** @description Every request delivery didn't answer: the API, or 404. */
export const routeApi: MuxHandler = async (route) => {
	const { req, res, state, url } = route
	if (url.pathname.startsWith('/data/v1/')) {
		routeData(route)
		return true
	}
	const isSystem = url.pathname.startsWith('/system/v1/')
	if (!url.pathname.startsWith('/video/v1/') && !isSystem) {
		return sendNotFound(res)
	}
	if (req.headers.authorization !== state.basicAuth) {
		sendError(res, 401, 'unauthorized', 'Unauthorized request')
		return true
	}
	const body = parseBody(route, await readBody(req))
	if (body === null) {
		return true
	}
	// Drop "video|system", "v1".
	const segments = url.pathname
		.split('/')
		.filter((s) => s !== '')
		.slice(2)
	const api: MuxApiRoute = { ...route, body, segments }
	if (isSystem) {
		routeSystem(api)
	} else if (!uploads(api)) {
		routeAssets(api)
	}
	return true
}
