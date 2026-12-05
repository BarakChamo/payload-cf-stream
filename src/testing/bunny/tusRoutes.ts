/** @description Tus uploads: `POST /tusupload` creates, `HEAD`/`PATCH /tusupload/:videoId`. */
import type { IncomingMessage } from 'node:http'

import { hexEquals, tusUploadSignature } from '../../providers/bunny/signing.js'
import { BUNNY_VIDEO_STATUS } from '../../providers/bunny/types.js'
import { decodeTusMetadata } from '../../providers/cloudflare/tus.js'
import { readBody } from '../shared/http.js'
import { CORS, sendPlain } from './http.js'
import type { BunnyHandler, BunnyRoute } from './http.js'
import type { BunnyState } from './state.js'
import type { FakeVideo } from './types.js'

const header = (req: IncomingMessage, name: string): string | undefined => {
	const value = req.headers[name]
	return typeof value === 'string' && value !== '' ? value : undefined
}

/** @description Checks the tus signature headers. Returns the video, or an HTTP status on failure. */
const checkTusHeaders = (state: BunnyState, req: IncomingMessage): FakeVideo | number => {
	const signature = header(req, 'authorizationsignature')
	const expireHeader = header(req, 'authorizationexpire')
	const videoId = header(req, 'videoid')
	const libraryId = header(req, 'libraryid')
	if (signature === undefined || videoId === undefined || expireHeader === undefined) {
		return 401
	}
	const expire = Number(expireHeader)
	const { apiKey } = state.settings
	if (libraryId !== state.settings.libraryId || !(expire >= Math.floor(Date.now() / 1000))) {
		return 400
	}
	const expected = tusUploadSignature({ apiKey, expires: expire, libraryId, videoId })
	if (!hexEquals(signature, expected)) {
		return 401
	}
	return state.videos.get(videoId) ?? 404
}

const STATUS_TEXT: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized' }

const create: BunnyHandler = async ({ method, req, res, state, url }) => {
	if (url.pathname !== '/tusupload' || method !== 'POST') {
		return false
	}
	const checked = checkTusHeaders(state, req)
	if (typeof checked === 'number') {
		return sendPlain(res, checked, STATUS_TEXT[checked] ?? 'Not Found')
	}
	const length = Number(req.headers['upload-length'])
	const meta = decodeTusMetadata(header(req, 'upload-metadata'))
	const { filetype, title } = meta
	if (!(length > 0) || typeof title !== 'string' || title === '' || typeof filetype !== 'string') {
		return sendPlain(res, 400, 'Upload-Length and the title and filetype metadata are required')
	}
	checked.title = title
	checked.upload = { length, offset: 0 }
	return sendPlain(res, 201, undefined, {
		location: `${state.baseUrl}/tusupload/${checked.guid}`,
		'tus-resumable': '1.0.0',
	})
}

const patch = async (
	{ req, res, state }: BunnyRoute,
	video: FakeVideo,
	upload: { length: number; offset: number },
	headers: Record<string, string>,
): Promise<true> => {
	const offset = Number(req.headers['upload-offset'])
	if (offset !== upload.offset) {
		res.writeHead(409, headers)
		res.end('offset mismatch')
		return true
	}
	const chunk = await readBody(req)
	upload.offset = Math.min(offset + chunk.length, upload.length)
	video.storageSize = upload.offset
	if (upload.offset >= upload.length && video.status === BUNNY_VIDEO_STATUS.Created) {
		state.onUploaded(video)
	}
	res.writeHead(204, { ...headers, 'upload-offset': String(upload.offset) })
	res.end()
	return true
}

const resume: BunnyHandler = async (route) => {
	const { method, req, res, state, url } = route
	const match = /^\/tusupload\/(?<id>[^/]+)$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || (method !== 'HEAD' && method !== 'PATCH')) {
		return false
	}
	const checked = checkTusHeaders(state, req)
	if (typeof checked === 'number') {
		return sendPlain(res, checked)
	}
	const { upload } = checked
	if (checked.guid !== decodeURIComponent(match.groups.id) || !upload) {
		return sendPlain(res, 404)
	}
	const headers = {
		...CORS,
		'tus-resumable': '1.0.0',
		'upload-length': String(upload.length),
		'upload-offset': String(upload.offset),
	}
	if (method === 'HEAD') {
		res.writeHead(200, { ...headers, 'cache-control': 'no-store' })
		res.end()
		return true
	}
	return patch(route, checked, upload, headers)
}

export const TUS_ROUTES: readonly BunnyHandler[] = [create, resume]
