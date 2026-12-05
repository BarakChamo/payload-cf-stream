/** @description Routes of one video: heatmap, thumbnail, captions and transcription. */
import { randomBytes } from 'node:crypto'

import type { BunnyCaption } from '../../providers/bunny/types.js'
import { BUNNY_VIDEO_STATUS, BUNNY_WEBHOOK_STATUS } from '../../providers/bunny/types.js'
import { json, sendStatus } from './http.js'
import type { BunnyApiRoute, VideoHandler } from './http.js'
import type { FakeVideo } from './types.js'

const heatmapSegments = (): Record<string, number> => {
	const segments: Record<string, number> = {}
	for (let i = 0; i < 10; i += 1) {
		segments[String(i)] = 100 - i * 10
	}
	return segments
}

/** @description `GET /videos/:guid/heatmap`. */
const heatmap: VideoHandler = ({ method, res, segments, state }, video) => {
	if (segments[1] !== 'heatmap' || segments[2] !== undefined || method !== 'GET') {
		return false
	}
	// Ten segments, fading from 100 at the start; nothing for unfinished videos or with heatmaps off.
	const on = state.library.heatmap && video.status === BUNNY_VIDEO_STATUS.Finished
	return json(res, 200, { heatmap: on ? heatmapSegments() : {} })
}

/**
 * @description Like Bunny: the chosen image is copied to a new, uniquely named file (so CDN caches
 * never serve a stale thumbnail), and the video points at it.
 */
const thumbnailCopy = (): string => `thumbnail_${randomBytes(4).toString('hex')}.jpg`

/** @description Bunny fetches the image itself, so private and local hosts fail. */
const PRIVATE_HOST = /^(?:localhost|127\.|10\.|192\.168\.|\[::1\])|\.local$/u

const hostOf = (url: string): string | undefined => {
	try {
		return new URL(url).hostname
	} catch {
		return undefined
	}
}

/** @description `POST /videos/:guid/thumbnail?thumbnailUrl=`: a generated frame or an image URL. */
const thumbnail: VideoHandler = ({ method, res, segments, url }, video) => {
	if (segments[1] !== 'thumbnail' || method !== 'POST') {
		return false
	}
	const thumb = url.searchParams.get('thumbnailUrl') ?? ''
	if (/^thumbnail_\d\.jpg$/u.test(thumb)) {
		video.thumbnailFileName = thumbnailCopy()
		video.thumbnailSource = thumb
		delete video.customThumbnailUrl
	} else if (thumb !== '') {
		const host = hostOf(thumb)
		if (host === undefined) {
			return sendStatus(res, 400, 'Invalid thumbnail URL')
		}
		if (PRIVATE_HOST.test(host)) {
			return sendStatus(res, 400, 'Failed to download the thumbnail image')
		}
		video.customThumbnailUrl = thumb
		video.thumbnailFileName = thumbnailCopy()
		video.thumbnailSource = thumb
	}
	return sendStatus(res, 200, 'OK')
}

const withoutLanguage = (video: FakeVideo, srclang: string): BunnyCaption[] =>
	(video.captions ?? []).filter((c) => c.srclang !== srclang)

const addCaption = ({ body, res }: BunnyApiRoute, video: FakeVideo, srclang: string): true => {
	// Anything but a base64 string decodes to an invalid file.
	const file = typeof body.captionsFile === 'string' ? body.captionsFile : ''
	const content = Buffer.from(file, 'base64').toString('utf8')
	if (!/^\uFEFF?WEBVTT/u.test(content) && !/^\d+\r?\n\d\d:/u.test(content)) {
		return sendStatus(res, 400, 'Invalid captions file')
	}
	const label = typeof body.label === 'string' ? body.label : srclang
	video.captions = [...withoutLanguage(video, srclang), { label, srclang, version: 1 }]
	video.captionFiles.set(srclang, content)
	return sendStatus(res, 200, 'OK')
}

/** @description `POST|DELETE /videos/:guid/captions/:srclang`. */
const captions: VideoHandler = (route, video) => {
	const { method, res, segments } = route
	const srclang = segments[2]
	if (segments[1] !== 'captions' || srclang === undefined) {
		return false
	}
	if (method === 'POST') {
		return addCaption(route, video, srclang)
	}
	if (method === 'DELETE') {
		if (!(video.captions ?? []).some((c) => c.srclang === srclang)) {
			return sendStatus(res, 404, 'Caption not found')
		}
		video.captions = withoutLanguage(video, srclang)
		video.captionFiles.delete(srclang)
		return sendStatus(res, 200, 'OK')
	}
	return false
}

/** @description Adds the auto-generated caption of a language. */
const addGenerated = (video: FakeVideo, language: string): void => {
	const srclang = `${language}-auto`
	video.captions = [
		...withoutLanguage(video, srclang),
		{ label: `${language} (auto-generated)`, srclang, version: 1 },
	]
	video.captionFiles.set(srclang, `WEBVTT\n\n00:00.000 --> 00:01.000\n[${language}]\n`)
}

/** @description `POST /videos/:guid/transcribe { targetLanguages? }`: captions after a delay. */
const transcribe: VideoHandler = ({ body, method, res, segments, state }, video) => {
	if (segments[1] !== 'transcribe' || segments[2] !== undefined || method !== 'POST') {
		return false
	}
	const languages: string[] = Array.isArray(body.targetLanguages)
		? body.targetLanguages.map(String)
		: []
	if (video.status !== BUNNY_VIDEO_STATUS.Finished) {
		return sendStatus(res, 400, 'The video is not ready')
	}
	state.schedule(() => {
		if (!state.videos.has(video.guid)) {
			return
		}
		for (const language of languages.length > 0 ? languages : ['en']) {
			addGenerated(video, language)
		}
		void state.sendWebhook(video, BUNNY_WEBHOOK_STATUS.CaptionsGenerated)
	}, state.settings.processingDelayMs)
	return sendStatus(res, 200, 'OK')
}

export const VIDEO_ROUTES: readonly VideoHandler[] = [heatmap, thumbnail, captions, transcribe]
