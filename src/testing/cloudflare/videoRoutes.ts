/** @description Routes of one video (`/stream/:uid/…`): the video itself, tokens and captions. */
import { signStreamToken } from '../../providers/cloudflare/signing.js'
import type { StreamCaption } from '../../providers/cloudflare/types.js'
import { generateRsaKeyPair, sendJson } from '../shared/http.js'
import { BAD_REQUEST, envelope, failure, NOT_FOUND } from './http.js'
import type { CloudflareApiRoute, VideoHandler } from './http.js'
import { AUDIO_ROUTES, DOWNLOAD_ROUTES } from './mediaRoutes.js'
import { publicVideo } from './state.js'
import type { FakeVideo } from './types.js'

/** @description `GET`, `POST` (update) and `DELETE /stream/:uid`. */
const video: VideoHandler = ({ body, method, res, segments, state }, found) => {
	if (segments[1] !== undefined) {
		return false
	}
	if (method === 'GET') {
		sendJson(res, 200, envelope(publicVideo(found)))
		return true
	}
	if (method === 'POST') {
		state.applySettings(found, body)
		sendJson(res, 200, envelope(publicVideo(found)))
		return true
	}
	if (method === 'DELETE') {
		state.videos.delete(found.uid)
		res.writeHead(200)
		res.end()
		return true
	}
	return false
}

/** @description `POST /stream/:uid/token`: Cloudflare-minted tokens, emulated with an internal key. */
const token: VideoHandler = ({ body, method, res, segments, state }, found) => {
	if (segments[1] !== 'token' || method !== 'POST') {
		return false
	}
	let [kid] = state.keys.keys()
	if (kid === undefined || kid === '') {
		const created = generateRsaKeyPair()
		kid = 'internal'
		state.keys.set(kid, created.publicKey)
		state.internalKey = created.privateKey
	}
	const internal = state.internalKey
	if (!internal) {
		sendJson(res, 500, failure(10_000, 'no internal key'))
		return true
	}
	const nowSeconds = Math.floor(Date.now() / 1000)
	const exp = typeof body.exp === 'number' ? body.exp : nowSeconds + 3600
	const pem = internal.export({ format: 'pem', type: 'pkcs1' }).toString()
	const expiresIn = Math.max(1, exp - Math.floor(Date.now() / 1000))
	const signed = signStreamToken({
		expiresIn,
		keyId: kid,
		pem,
		videoUID: found.uid,
	})
	sendJson(res, 200, envelope({ token: signed }))
	return true
}

const withoutLanguage = (captions: StreamCaption[], language: string): StreamCaption[] =>
	captions.filter((c) => c.language !== language)

const uploadCaption = (
	{ contentType, rawBody, res }: CloudflareApiRoute,
	found: FakeVideo,
	language: string,
): void => {
	if (!contentType.includes('multipart/form-data') || !rawBody.includes(Buffer.from('WEBVTT'))) {
		sendJson(res, 400, failure(BAD_REQUEST, 'Expected a WebVTT file'))
		return
	}
	const caption: StreamCaption = { generated: false, label: language, language, status: 'ready' }
	found.captions = [...withoutLanguage(found.captions, language), caption]
	sendJson(res, 200, envelope(caption))
}

const generateCaption = (
	{ res, state }: CloudflareApiRoute,
	found: FakeVideo,
	language: string,
): void => {
	const caption: StreamCaption = {
		generated: true,
		label: `${language} (auto-generated)`,
		language,
		status: 'inprogress',
	}
	found.captions = [...withoutLanguage(found.captions, language), caption]
	state.schedule(() => {
		caption.status = 'ready'
	}, state.settings.processingDelayMs)
	sendJson(res, 200, envelope(caption))
}

/** @description `/stream/:uid/captions[/:language[/generate|/vtt]]`. */
const captions: VideoHandler = (route, found) => {
	const { method, res, segments } = route
	const [, second, language, action] = segments
	if (second !== 'captions') {
		return false
	}
	if (language === undefined) {
		if (method !== 'GET') {
			return false
		}
		sendJson(res, 200, envelope(found.captions))
		return true
	}
	if (action === undefined && method === 'PUT') {
		uploadCaption(route, found, language)
		return true
	}
	if (action === 'generate' && method === 'POST') {
		generateCaption(route, found, language)
		return true
	}
	if (action === 'vtt' && method === 'GET') {
		res.writeHead(200, { 'content-type': 'text/vtt' })
		res.end('WEBVTT\n')
		return true
	}
	if (action === undefined && method === 'DELETE') {
		found.captions = withoutLanguage(found.captions, language)
		sendJson(res, 200, envelope(''))
		return true
	}
	return false
}

const VIDEO_ROUTES: readonly VideoHandler[] = [
	video,
	token,
	captions,
	...AUDIO_ROUTES,
	...DOWNLOAD_ROUTES,
]

/** @description Routes under `/stream/:uid`: 404 for unknown videos and unknown routes. */
export const routeVideo = (route: CloudflareApiRoute): void => {
	const [uid] = route.segments
	const found = uid === undefined ? undefined : route.state.videos.get(uid)
	if (!found) {
		sendJson(route.res, 404, failure(NOT_FOUND, 'Not Found'))
		return
	}
	for (const handler of VIDEO_ROUTES) {
		if (handler(route, found)) {
			return
		}
	}
	sendJson(route.res, 404, failure(NOT_FOUND, 'Not Found'))
}
