/** @description A video's extra media: audio tracks (`/stream/:uid/audio`) and downloads. */
import type {
	StreamAudioTrack,
	StreamDownloadStatus,
	StreamDownloadType,
} from '../../providers/cloudflare/types.js'
import { sendJson } from '../shared/http.js'
import { BAD_REQUEST, envelope, failure, NOT_FOUND } from './http.js'
import type { CloudflareApiRoute, VideoHandler } from './http.js'
import { randomUid } from './state.js'
import type { FakeVideo } from './types.js'

/** @description `POST /stream/:uid/audio/copy { label, url }`. */
const copyAudio = ({ body, res, state }: CloudflareApiRoute, video: FakeVideo): void => {
	const { label, url } = body
	if (typeof label !== 'string' || label === '' || typeof url !== 'string') {
		sendJson(res, 400, failure(BAD_REQUEST, 'label and url are required'))
		return
	}
	const added: StreamAudioTrack = { default: false, label, status: 'queued', uid: randomUid() }
	video.audio.push(added)
	state.audioSources.push({ assetId: video.uid, label, trackId: added.uid, url })
	state.schedule(() => {
		added.status = 'ready'
	}, state.settings.processingDelayMs)
	sendJson(res, 200, envelope(added))
}

const updateAudio = (
	{ body, res }: CloudflareApiRoute,
	video: FakeVideo,
	track: StreamAudioTrack,
): void => {
	if (typeof body.label === 'string' && body.label !== '') {
		track.label = body.label
	}
	if (body.default === true) {
		for (const t of video.audio) {
			t.default = t === track
		}
	}
	sendJson(res, 200, envelope(track))
}

const deleteAudio = (
	{ res }: CloudflareApiRoute,
	video: FakeVideo,
	track: StreamAudioTrack,
): void => {
	if (track.default === true) {
		sendJson(
			res,
			400,
			failure(
				BAD_REQUEST,
				'Unable to delete default audio. Please assign another audio as default prior to deletion.',
			),
		)
		return
	}
	video.audio = video.audio.filter((t) => t !== track)
	sendJson(res, 200, envelope('ok'))
}

/**
 * @description Like Cloudflare: labels needn't be unique, `default: false` is ignored and the
 * default can't be deleted.
 */
const audio: VideoHandler = (route, video) => {
	const { method, res, segments } = route
	const [, second, third] = segments
	if (second !== 'audio') {
		return false
	}
	if (third === undefined && method === 'GET') {
		sendJson(res, 200, envelope({ audio: video.audio }))
		return true
	}
	if (third === 'copy' && method === 'POST') {
		copyAudio(route, video)
		return true
	}
	const track = video.audio.find((t) => t.uid === third)
	if (!track) {
		sendJson(res, 404, failure(NOT_FOUND, 'Audio track not found'))
		return true
	}
	if (method === 'PATCH') {
		updateAudio(route, video, track)
		return true
	}
	if (method === 'DELETE') {
		deleteAudio(route, video, track)
		return true
	}
	return false
}

/** @description `POST /stream/:uid/downloads[/audio]`: ready after the processing delay. */
const createDownload = (
	{ res, state }: CloudflareApiRoute,
	video: FakeVideo,
	type: StreamDownloadType,
): void => {
	const ext = type === 'audio' ? 'audio.m4a' : 'default.mp4'
	const entry: StreamDownloadStatus = {
		percentComplete: 0,
		status: 'inprogress',
		url: `${state.deliveryBaseUrl}/${video.uid}/downloads/${ext}`,
	}
	video.downloads[type] = entry
	state.schedule(() => {
		// A download deleted (or replaced) before it finished must stay that way.
		if (video.downloads[type] === entry) {
			video.downloads[type] = { ...entry, percentComplete: 100, status: 'ready' }
		}
	}, state.settings.processingDelayMs)
	sendJson(res, 200, envelope({ [type]: entry }))
}

const downloads: VideoHandler = (route, video) => {
	const { method, res, segments } = route
	const [, second, third] = segments
	if (second !== 'downloads') {
		return false
	}
	if (third === undefined && method === 'GET') {
		sendJson(res, 200, envelope(video.downloads))
		return true
	}
	if (method === 'POST' && (third === undefined || third === 'audio')) {
		createDownload(route, video, third === 'audio' ? 'audio' : 'default')
		return true
	}
	if (method === 'DELETE' && (third === 'default' || third === 'audio')) {
		if (third === 'audio') {
			delete video.downloads.audio
		} else {
			delete video.downloads.default
		}
		sendJson(res, 200, envelope(''))
		return true
	}
	return false
}

export const AUDIO_ROUTES: readonly VideoHandler[] = [audio]
export const DOWNLOAD_ROUTES: readonly VideoHandler[] = [downloads]
