/** @description The fake's test controls (`/__fake/…`), so tests in another process can drive it. */
import type { VideoStatus } from '../../core/status.js'
import { isRecord, readJsonObject, sendJson } from '../shared/http.js'
import { CORS, sendError } from './http.js'
import type { MuxHandler } from './http.js'
import { NEUTRAL_TO_MUX } from './types.js'

const isVideoStatus = (value: unknown): value is VideoStatus =>
	typeof value === 'string' && Object.hasOwn(NEUTRAL_TO_MUX, value)

const optionalString = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The same on every fake: `POST /__fake/assets/:id/status { status, error? }`. */
const assetStatus: MuxHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/__fake\/assets\/(?<id>[^/]+)\/status$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || method !== 'POST') {
		return false
	}
	const id = decodeURIComponent(match.groups.id)
	if (!state.assets.has(id)) {
		sendError(res, 404, 'not_found', 'Asset not found', CORS)
		return true
	}
	const body = await readJsonObject(req)
	if (!isVideoStatus(body.status)) {
		sendError(res, 400, 'invalid_parameters', 'status is required', CORS)
		return true
	}
	const { error } = body
	state.setStatus(
		id,
		body.status,
		isRecord(error)
			? { code: optionalString(error.code), message: optionalString(error.message) }
			: undefined,
	)
	sendJson(res, 200, { data: state.mustGet(id) }, CORS)
	return true
}

/** @description Mux fake only: `POST /__fake/webhook { url, secret }`. */
const webhook: MuxHandler = async ({ method, req, res, state, url }) => {
	if (url.pathname !== '/__fake/webhook' || method !== 'POST') {
		return false
	}
	const body = await readJsonObject(req)
	const target = typeof body.url === 'string' ? body.url : null
	const secret = optionalString(body.secret) ?? 'fake-webhook-secret'
	state.webhook = target === null || target === '' ? null : { secret, url: target }
	sendJson(res, 200, { data: { url: target } }, CORS)
	return true
}

export const CONTROL_ROUTES: readonly MuxHandler[] = [assetStatus, webhook]
