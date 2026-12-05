/** @description The fake's test controls (`/__fake/…`), so tests in another process can drive it. */
import type { VideoStatus } from '../../core/status.js'
import { NEUTRAL_TO_BUNNY_WEBHOOK_STATUS } from '../../providers/bunny/mapping.js'
import { isRecord, readJsonObject } from '../shared/http.js'
import { json, sendStatus } from './http.js'
import type { BunnyHandler } from './http.js'
import { publicVideo } from './state.js'

const isVideoStatus = (value: unknown): value is VideoStatus =>
	typeof value === 'string' && Object.hasOwn(NEUTRAL_TO_BUNNY_WEBHOOK_STATUS, value)

const optionalString = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The same on every fake: `POST /__fake/assets/:id/status { status, error? }`. */
const assetStatus: BunnyHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/__fake\/assets\/(?<id>[^/]+)\/status$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || method !== 'POST') {
		return false
	}
	const id = decodeURIComponent(match.groups.id)
	if (!state.videos.has(id)) {
		return sendStatus(res, 404, 'Not Found')
	}
	const body = await readJsonObject(req)
	if (!isVideoStatus(body.status)) {
		return sendStatus(res, 400, 'status is required')
	}
	const { error } = body
	state.setStatus(
		id,
		body.status,
		isRecord(error)
			? { code: optionalString(error.code), message: optionalString(error.message) }
			: undefined,
	)
	return json(res, 200, publicVideo(state.mustGet(id)))
}

/** @description Bunny fake only: `GET /__fake/library`, `POST /__fake/library { ...settings }`. */
const library: BunnyHandler = async ({ method, req, res, state, url }) => {
	if (url.pathname !== '/__fake/library' || (method !== 'POST' && method !== 'GET')) {
		return false
	}
	if (method === 'POST') {
		const body = await readJsonObject(req)
		Object.assign(state.library, body)
	}
	return json(res, 200, state.library)
}

export const CONTROL_ROUTES: readonly BunnyHandler[] = [assetStatus, library]
