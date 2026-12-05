/** @description The fake's test controls (`/__fake/…`), so tests in another process can drive it. */
import type { VideoStatus } from '../../core/status.js'
import type { StreamVideoState } from '../../providers/cloudflare/types.js'
import { STREAM_VIDEO_STATES } from '../../providers/cloudflare/types.js'
import { isRecord, readJsonObject, sendJson } from '../shared/http.js'
import { BAD_REQUEST, CORS, envelope, failure, NOT_FOUND } from './http.js'
import type { CloudflareHandler } from './http.js'
import { publicVideo } from './state.js'
import { NEUTRAL_TO_STATE } from './types.js'

const isVideoStatus = (value: unknown): value is VideoStatus =>
	typeof value === 'string' && Object.hasOwn(NEUTRAL_TO_STATE, value)

const isStreamVideoState = (value: unknown): value is StreamVideoState =>
	typeof value === 'string' && (STREAM_VIDEO_STATES as readonly string[]).includes(value)

const optionalString = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The `error` of a control body as a stream error, if there is one. */
const errorOf = (
	value: unknown,
	textField: 'message' | 'text',
): undefined | { code?: string; text?: string } =>
	isRecord(value)
		? { code: optionalString(value.code), text: optionalString(value[textField]) }
		: undefined

const timeOf = (value: unknown): Date | string => {
	if (typeof value === 'string') {
		return value
	}
	return typeof value === 'number' ? new Date(value) : new Date()
}

/** @description The same on every fake: `POST /__fake/assets/:id/status { status, error? }`. */
const assetStatus: CloudflareHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/__fake\/assets\/(?<id>[^/]+)\/status$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || method !== 'POST') {
		return false
	}
	const id = decodeURIComponent(match.groups.id)
	if (!state.videos.has(id)) {
		sendJson(res, 404, failure(NOT_FOUND, 'Not Found'), CORS)
		return true
	}
	const body = await readJsonObject(req)
	if (!isVideoStatus(body.status)) {
		sendJson(res, 400, failure(BAD_REQUEST, 'status is required'), CORS)
		return true
	}
	state.setState(id, NEUTRAL_TO_STATE[body.status], errorOf(body.error, 'message'))
	const video = publicVideo(state.mustGet(id))
	sendJson(res, 200, envelope(video), CORS)
	return true
}

/** @description Cloudflare fake only: `POST /__fake/videos/:uid/state { state, error? }`. */
const videoState: CloudflareHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/__fake\/videos\/(?<uid>[a-f0-9]+)\/state$/u.exec(url.pathname)
	if (match?.groups?.uid === undefined || method !== 'POST') {
		return false
	}
	const { uid } = match.groups
	if (!state.videos.has(uid)) {
		sendJson(res, 404, failure(NOT_FOUND, 'Not Found'), CORS)
		return true
	}
	const body = await readJsonObject(req)
	if (!isStreamVideoState(body.state)) {
		sendJson(res, 400, failure(BAD_REQUEST, 'state is required'), CORS)
		return true
	}
	const video = state.setState(uid, body.state, errorOf(body.error, 'text'))
	sendJson(res, 200, envelope(publicVideo(video)), CORS)
	return true
}

/**
 * @description Cloudflare fake only: `POST /__fake/videos/:uid/minutes-viewed { minutes, country?,
 * time? }`.
 */
const minutesViewed: CloudflareHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/__fake\/videos\/(?<uid>[a-f0-9]+)\/minutes-viewed$/u.exec(url.pathname)
	if (match?.groups?.uid === undefined || method !== 'POST') {
		return false
	}
	const body = await readJsonObject(req)
	if (!(typeof body.minutes === 'number' && body.minutes > 0)) {
		sendJson(res, 400, failure(BAD_REQUEST, 'minutes is required'), CORS)
		return true
	}
	state.minutesViewed.push({
		country: typeof body.country === 'string' ? body.country : 'US',
		minutes: body.minutes,
		time: timeOf(body.time),
		uid: match.groups.uid,
	})
	sendJson(res, 200, envelope({ ok: true }), CORS)
	return true
}

export const CONTROL_ROUTES: readonly CloudflareHandler[] = [assetStatus, videoState, minutesViewed]
