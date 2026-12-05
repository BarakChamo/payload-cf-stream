/** @description Watermark profiles (`/stream/watermarks`). */
import { randomBytes } from 'node:crypto'

import type { StreamWatermark, StreamWatermarkPosition } from '../../providers/cloudflare/types.js'
import { STREAM_WATERMARK_POSITIONS } from '../../providers/cloudflare/types.js'
import { sendJson } from '../shared/http.js'
import { BAD_REQUEST, envelope, failure, NOT_FOUND } from './http.js'
import type { CloudflareApiHandler } from './http.js'
import type { CloudflareState } from './state.js'

const DEFAULT_SETTINGS = { opacity: 1, padding: 0.05, scale: 0.15 } as const
type SettingKey = keyof typeof DEFAULT_SETTINGS
const SETTING_KEYS: readonly SettingKey[] = ['opacity', 'padding', 'scale']

const isPosition = (value: string): value is StreamWatermarkPosition =>
	(STREAM_WATERMARK_POSITIONS as readonly string[]).includes(value)

/** @description `POST /stream/watermarks` from a URL, with Cloudflare's checks. */
const createWatermark = (
	state: CloudflareState,
	body: Record<string, unknown>,
): StreamWatermark | string => {
	if (typeof body.url !== 'string' || !/^https?:\/\//u.test(body.url)) {
		return 'url must be an http(s) URL'
	}
	// The fake doesn't download the image: a URL that doesn't name a PNG stands for one that isn't.
	if (!/\.png$/iu.test(new URL(body.url).pathname)) {
		return 'Only PNG images are supported'
	}
	const settings: Record<SettingKey, number> = { ...DEFAULT_SETTINGS }
	for (const key of SETTING_KEYS) {
		const value = body[key] ?? settings[key]
		if (typeof value !== 'number' || !(value >= 0 && value <= 1)) {
			return `${key} must be between 0 and 1`
		}
		settings[key] = value
	}
	const position = body.position ?? 'upperRight'
	if (typeof position !== 'string' || !isPosition(position)) {
		return `position must be one of ${STREAM_WATERMARK_POSITIONS.join(', ')}`
	}
	const uid = randomBytes(16).toString('hex')
	const watermark: StreamWatermark = {
		...settings,
		created: new Date().toISOString(),
		downloadedFrom: body.url,
		height: 100,
		name: typeof body.name === 'string' ? body.name : '',
		position,
		size: 1000,
		uid,
		width: 100,
	}
	state.watermarks.set(uid, watermark)
	return watermark
}

/** @description `POST /watermarks`, `GET|DELETE /watermarks/:uid`; anything else falls through. */
export const watermarkRoutes: CloudflareApiHandler = ({ body, method, res, segments, state }) => {
	const [first, second] = segments
	if (first !== 'watermarks') {
		return false
	}
	if (method === 'POST' && second === undefined) {
		const created = createWatermark(state, body)
		if (typeof created === 'string') {
			sendJson(res, 400, failure(BAD_REQUEST, created))
		} else {
			sendJson(res, 200, envelope(created))
		}
		return true
	}
	const watermark = second === undefined ? undefined : state.watermarks.get(second)
	if (!watermark) {
		sendJson(res, 404, failure(NOT_FOUND, 'Not Found'))
		return true
	}
	if (method === 'GET') {
		sendJson(res, 200, envelope(watermark))
		return true
	}
	if (method === 'DELETE') {
		state.watermarks.delete(watermark.uid)
		sendJson(res, 200, envelope(''))
		return true
	}
	return false
}
