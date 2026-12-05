/** @description `/video/v1/assets/…`: creating, listing and updating assets and playback ids. */
import type { MuxAsset, MuxMp4Support, MuxPlaybackId } from '../../providers/mux/types.js'
import { isRecord, sendJson } from '../shared/http.js'
import { newId, sendInvalid, sendNoContent, sendNotFound } from './http.js'
import type { AssetHandler, MuxApiRoute } from './http.js'
import { applyMp4Support } from './state.js'
import { RENDITION_ROUTES, TRACK_ROUTES } from './trackRoutes.js'
import { invalidOverlay, isAssetMeta, isNewAssetSettings } from './validation.js'

/** @description `POST /assets { inputs: [{ url }, ...overlays], ...settings }`. */
const createAsset = ({ body, res, state }: MuxApiRoute): void => {
	const first: unknown = Array.isArray(body.inputs) ? body.inputs[0] : undefined
	if (!isRecord(first) || typeof first.url !== 'string' || first.url === '') {
		sendInvalid(res, 'inputs[0].url is required')
		return
	}
	const invalid = invalidOverlay(body.inputs)
	if (invalid !== null) {
		sendInvalid(res, invalid)
		return
	}
	if (!isNewAssetSettings(body)) {
		sendInvalid(res, 'The asset settings are invalid')
		return
	}
	const asset = state.newAsset(body)
	state.ingest(asset)
	sendJson(res, 201, { data: asset })
}

const decodeCursor = (cursor: string): string => Buffer.from(cursor, 'base64url').toString()

/** @description `GET /assets`: newest first, by page or cursor, optionally by upload. */
const listAssets = ({ res, state, url }: MuxApiRoute): void => {
	const params = url.searchParams
	const requested = Number(params.get('limit') ?? 25)
	const limit = Math.max(1, Math.min(requested, 100))
	const cursor = params.get('cursor')
	const page = Math.max(1, Number(params.get('page') ?? 1))
	const offset =
		cursor === null || cursor === '' ? (page - 1) * limit : Number(decodeCursor(cursor))
	const uploadId = params.get('upload_id')
	const list = [...state.assets.values()]
		.toSorted((a, b) => Number(b.created_at ?? 0) - Number(a.created_at ?? 0))
		.filter((a) => uploadId === null || uploadId === '' || a.upload_id === uploadId)
	const items = list.slice(offset, offset + limit)
	const next =
		offset + limit < list.length ? Buffer.from(String(offset + limit)).toString('base64url') : null
	sendJson(res, 200, { data: items, next_cursor: next })
}

/** @description Checks a `thumbnail_time` update. Returns the error message, or null. */
const invalidThumbnailTime = (asset: MuxAsset, time: unknown): null | string => {
	// Like Mux: only on a ready asset, from 0 to just below its duration.
	if (asset.status !== 'ready') {
		return 'thumbnail_time can only be set on a ready asset'
	}
	if (typeof time !== 'number' || time < 0 || time >= (asset.duration ?? 0)) {
		return 'thumbnail_time must be at least 0 and less than the duration'
	}
	return null
}

const updateAsset = ({ body, res }: MuxApiRoute, asset: MuxAsset): void => {
	if (body.thumbnail_time !== undefined) {
		const invalid = invalidThumbnailTime(asset, body.thumbnail_time)
		if (invalid !== null) {
			sendInvalid(res, invalid)
			return
		}
	}
	if (isAssetMeta(body.meta)) {
		asset.meta = body.meta
	}
	if (typeof body.passthrough === 'string') {
		asset.passthrough = body.passthrough
	}
	if (typeof body.thumbnail_time === 'number') {
		asset.thumbnail_time = body.thumbnail_time
	}
	sendJson(res, 200, { data: asset })
}

/** @description `GET`, `PATCH` and `DELETE /assets/:id`. */
const asset: AssetHandler = (route, found) => {
	const { method, res, segments, state } = route
	if (segments[2] !== undefined) {
		return false
	}
	if (method === 'GET') {
		sendJson(res, 200, { data: found })
		return true
	}
	if (method === 'PATCH') {
		updateAsset(route, found)
		return true
	}
	if (method === 'DELETE') {
		state.assets.delete(found.id)
		return sendNoContent(res)
	}
	return false
}

/** @description `DELETE /assets/:id/thumbnail-time`: back to Mux's default frame. */
const thumbnailTime: AssetHandler = ({ method, res, segments }, found) => {
	if (segments[2] !== 'thumbnail-time' || segments[3] !== undefined || method !== 'DELETE') {
		return false
	}
	delete found.thumbnail_time
	return sendNoContent(res)
}

const MP4_SUPPORT_VALUES: ReadonlySet<string> = new Set([
	'audio-only',
	'audio-only,capped-1080p',
	'capped-1080p',
	'none',
	'standard',
])

const isMp4Support = (value: unknown): value is MuxMp4Support =>
	typeof value === 'string' && MP4_SUPPORT_VALUES.has(value)

/**
 * @description `PUT /assets/:id/mp4-support`: the deprecated MP4 setting (`none` removes it and its
 * files).
 */
const mp4Support: AssetHandler = ({ body, method, res, segments }, found) => {
	if (segments[2] !== 'mp4-support' || segments[3] !== undefined || method !== 'PUT') {
		return false
	}
	const value = body.mp4_support
	if (!isMp4Support(value)) {
		return sendInvalid(res, 'mp4_support is invalid')
	}
	const hasRenditions = found.static_renditions?.files?.some((f) => f.id !== undefined) === true
	if (value !== 'none' && hasRenditions) {
		return sendInvalid(res, 'mp4_support cannot be used on an asset with static renditions')
	}
	applyMp4Support(found, value, 'ready')
	sendJson(res, 200, { data: found })
	return true
}

/** @description `POST /assets/:id/playback-ids`, `DELETE /assets/:id/playback-ids/:id`. */
const playbackIds: AssetHandler = ({ body, method, res, segments }, found) => {
	const third = segments[2]
	const fourth = segments[3]
	if (third !== 'playback-ids') {
		return false
	}
	if (fourth === undefined && method === 'POST') {
		const { policy } = body
		if (policy !== 'public' && policy !== 'signed') {
			return sendInvalid(res, 'policy must be public or signed')
		}
		const playback: MuxPlaybackId = { id: newId(), policy }
		found.playback_ids = [...(found.playback_ids ?? []), playback]
		sendJson(res, 201, { data: playback })
		return true
	}
	if (fourth !== undefined && method === 'DELETE') {
		if (found.playback_ids?.some((p) => p.id === fourth) !== true) {
			return sendNotFound(res, 'Playback ID not found')
		}
		found.playback_ids = found.playback_ids.filter((p) => p.id !== fourth)
		return sendNoContent(res)
	}
	return false
}

const ASSET_ROUTES: readonly AssetHandler[] = [
	asset,
	thumbnailTime,
	mp4Support,
	playbackIds,
	...TRACK_ROUTES,
	...RENDITION_ROUTES,
]

/** @description `/video/v1/assets[/:id/…]`, and 404 for any other `/video/v1/…` path. */
export const routeAssets = (route: MuxApiRoute): void => {
	const { method, res, segments, state } = route
	const [first, second] = segments
	if (first !== 'assets') {
		sendNotFound(res)
		return
	}
	if (second === undefined && method === 'POST') {
		createAsset(route)
		return
	}
	if (second === undefined && method === 'GET') {
		listAssets(route)
		return
	}
	const found = second === undefined ? undefined : state.assets.get(second)
	if (!found) {
		sendNotFound(res, 'Asset not found')
		return
	}
	if (!ASSET_ROUTES.some((handler) => handler(route, found))) {
		sendNotFound(res)
	}
}
