/** @description An asset's tracks (`…/tracks`) and static renditions (`…/static-renditions`). */
import type { MuxAsset, MuxStaticRendition, MuxTrack } from '../../providers/mux/types.js'
import { isRecord, sendJson } from '../shared/http.js'
import { event } from './events.js'
import { newId, sendInvalid, sendNoContent, sendNotFound } from './http.js'
import type { AssetHandler, MuxApiRoute } from './http.js'
import type { MuxState } from './state.js'
import { RENDITION_FILES } from './types.js'

interface NewTrack {
	language: string
	url: string
}

const addAudioTrack = (
	{ body, res, state }: MuxApiRoute,
	asset: MuxAsset,
	{ language, url }: NewTrack,
): void => {
	const name = typeof body.name === 'string' && body.name !== '' ? body.name : language
	if (asset.tracks?.some((t) => t.type === 'audio' && t.name === name) === true) {
		sendInvalid(res, `Track name '${name}' is not unique`)
		return
	}
	const audio: MuxTrack = {
		id: newId(),
		language_code: language,
		name,
		status: 'preparing',
		type: 'audio',
	}
	asset.tracks = [...(asset.tracks ?? []), audio]
	state.trackSources.push({
		assetId: asset.id,
		label: name,
		language,
		trackId: audio.id,
		type: 'audio',
		url,
	})
	state.schedule(() => {
		audio.status = 'ready'
	}, state.settings.processingDelayMs)
	sendJson(res, 201, { data: audio })
}

const addTextTrack = (
	{ body, res, state }: MuxApiRoute,
	asset: MuxAsset,
	{ language, url }: NewTrack,
): void => {
	const track: MuxTrack = {
		closed_captions: Boolean(body.closed_captions),
		id: newId(),
		language_code: language,
		...(typeof body.name === 'string' ? { name: body.name } : {}),
		status: 'preparing',
		text_source: 'uploaded',
		text_type: 'subtitles',
		type: 'text',
	}
	asset.tracks = [...(asset.tracks ?? []), track]
	state.trackSources.push({ assetId: asset.id, language, trackId: track.id, url })
	state.schedule(() => {
		track.status = 'ready'
	}, state.settings.processingDelayMs)
	sendJson(res, 201, { data: track })
}

/** @description `POST /assets/:id/tracks { url, type, language_code, name? }`. */
const addTrack = (route: MuxApiRoute, asset: MuxAsset): void => {
	const { body, res } = route
	const { language_code: language, type, url } = body
	if (
		typeof url !== 'string' ||
		(type !== 'text' && type !== 'audio') ||
		typeof language !== 'string'
	) {
		sendInvalid(res, 'url, type and language_code are required')
		return
	}
	if (asset.status !== 'ready') {
		sendInvalid(res, 'Asset is not ready')
		return
	}
	if (type === 'audio') {
		addAudioTrack(route, asset, { language, url })
	} else {
		addTextTrack(route, asset, { language, url })
	}
}

const updateTrack = ({ body, res }: MuxApiRoute, asset: MuxAsset, track: MuxTrack): void => {
	const { language_code: language, name } = body
	const tracks = asset.tracks ?? []
	if (
		typeof name === 'string' &&
		tracks.some((t) => t !== track && t.type === track.type && t.name === name)
	) {
		sendInvalid(res, `Track name '${name}' is not unique`)
		return
	}
	if (typeof name === 'string') {
		track.name = name
	}
	if (typeof language === 'string') {
		track.language_code = language
	}
	sendJson(res, 200, { data: track })
}

const optionalString = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description `POST /assets/:id/tracks/:id/generate-subtitles`: text tracks from an audio track. */
const generateSubtitles = (
	{ body, res, state }: MuxApiRoute,
	asset: MuxAsset,
	track: MuxTrack,
): void => {
	if (track.type !== 'audio') {
		sendInvalid(res, 'Subtitles can only be generated from an audio track')
		return
	}
	const requested: unknown[] = Array.isArray(body.generated_subtitles)
		? body.generated_subtitles
		: []
	const created = requested.map((s): MuxTrack => {
		const language = isRecord(s) ? optionalString(s.language_code) : undefined
		return {
			id: newId(),
			language_code: language === 'auto' ? (track.language_code ?? 'en') : language,
			name: isRecord(s) ? optionalString(s.name) : undefined,
			status: 'preparing',
			text_source: 'generated_vod',
			text_type: 'subtitles',
			type: 'text',
		}
	})
	asset.tracks = [...(asset.tracks ?? []), ...created]
	state.schedule(() => {
		for (const t of created) {
			t.status = 'ready'
		}
	}, state.settings.processingDelayMs)
	sendJson(res, 201, { data: created })
}

const tracks: AssetHandler = (route, asset) => {
	const { method, res, segments } = route
	const third = segments[2]
	const fourth = segments[3]
	const fifth = segments[4]
	if (third !== 'tracks') {
		return false
	}
	if (fourth === undefined && method === 'POST') {
		addTrack(route, asset)
		return true
	}
	const track = asset.tracks?.find((t) => t.id === fourth)
	if (!track) {
		return sendNotFound(res, 'Track not found')
	}
	if (fifth === undefined && method === 'PATCH') {
		updateTrack(route, asset, track)
		return true
	}
	if (fifth === undefined && method === 'DELETE') {
		if (track.type === 'video' || track.primary === true) {
			return sendInvalid(res, "Can't delete a primary audio track")
		}
		asset.tracks = (asset.tracks ?? []).filter((t) => t !== track)
		return sendNoContent(res)
	}
	if (fifth === 'generate-subtitles' && method === 'POST') {
		generateSubtitles(route, asset, track)
		return true
	}
	return false
}

const renditionReady = (state: MuxState, asset: MuxAsset, file: MuxStaticRendition): void => {
	file.status = 'ready'
	const data = { ...file, asset_id: asset.id }
	void state.sendWebhook(event('video.asset.static_rendition.ready', 'asset', asset.id, data))
}

/** @description `POST /assets/:id/static-renditions { resolution }`. */
const addRendition = ({ body, res, state }: MuxApiRoute, asset: MuxAsset): void => {
	if (asset.mp4_support !== undefined && asset.mp4_support !== 'none') {
		sendInvalid(res, 'Static renditions cannot be created on an asset with mp4_support enabled')
		return
	}
	const { resolution } = body
	if (resolution !== 'highest' && resolution !== 'audio-only') {
		sendInvalid(res, 'The fake supports highest and audio-only')
		return
	}
	const name = RENDITION_FILES[resolution]
	if (name === undefined) {
		sendInvalid(res, 'The fake supports highest and audio-only')
		return
	}
	const files = asset.static_renditions?.files ?? []
	if (files.some((f) => f.resolution === resolution)) {
		sendInvalid(res, 'Static rendition already exists')
		return
	}
	const file: MuxStaticRendition = {
		ext: name.endsWith('.m4a') ? 'm4a' : 'mp4',
		id: newId(),
		name,
		resolution,
		status: 'preparing',
		type: 'standard',
	}
	asset.static_renditions = { files: [...files, file] }
	state.schedule(() => {
		renditionReady(state, asset, file)
	}, state.settings.processingDelayMs)
	sendJson(res, 201, { data: file })
}

const renditions: AssetHandler = (route, asset) => {
	const { method, res, segments } = route
	const third = segments[2]
	const fourth = segments[3]
	if (third !== 'static-renditions') {
		return false
	}
	if (fourth === undefined && method === 'POST') {
		addRendition(route, asset)
		return true
	}
	if (fourth !== undefined && method === 'DELETE') {
		const files = asset.static_renditions?.files ?? []
		if (!files.some((f) => f.id === fourth)) {
			return sendNotFound(res, 'Static rendition not found')
		}
		asset.static_renditions = { files: files.filter((f) => f.id !== fourth) }
		return sendNoContent(res)
	}
	return false
}

export const TRACK_ROUTES: readonly AssetHandler[] = [tracks]
export const RENDITION_ROUTES: readonly AssetHandler[] = [renditions]
