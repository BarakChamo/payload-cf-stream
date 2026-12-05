/** @description Browser uploads: basic (`POST /upload/:uid`) and tus (`/tus/:uid`). */
import type { ServerResponse } from 'node:http'

import { TUS_CHUNK_MULTIPLE } from '../../providers/cloudflare/tus.js'
import { readBody, sendJson } from '../shared/http.js'
import { BAD_REQUEST, CORS, failure, NOT_FOUND } from './http.js'
import type { CloudflareHandler, CloudflareRoute } from './http.js'
import type { FakeVideo } from './types.js'

/** @description `POST /upload/:uid` (multipart, field "file"). */
const basicUpload: CloudflareHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/upload\/(?<uid>[a-f0-9]+)$/u.exec(url.pathname)
	if (match?.groups?.uid === undefined || method !== 'POST') {
		return false
	}
	const video = state.videos.get(match.groups.uid)
	if (video?.status?.state !== 'pendingupload') {
		sendJson(res, 404, failure(NOT_FOUND, 'Not Found'), CORS)
		return true
	}
	const body = await readBody(req)
	const contentType = req.headers['content-type'] ?? ''
	if (!contentType.includes('multipart/form-data') || !body.includes(Buffer.from('name="file"'))) {
		sendJson(res, 400, failure(BAD_REQUEST, 'Expected multipart upload with a "file" field'), CORS)
		return true
	}
	video.size = body.length
	// Like Cloudflare, the uploaded file's name replaces `meta.name`.
	const filename = /name="file"; filename="(?<name>[^"]*)"/u.exec(body.toString('latin1'))?.groups
		?.name
	if (filename !== undefined && filename !== '') {
		video.meta = { ...video.meta, name: Buffer.from(filename, 'latin1').toString('utf8') }
	}
	state.onUploaded(video)
	res.writeHead(200, CORS)
	res.end()
	return true
}

interface TusUpload {
	length: number
	video: FakeVideo
}

const tusPatch = async (
	{ req, res, state }: CloudflareRoute,
	{ length, video }: TusUpload,
	headers: Record<string, string>,
): Promise<void> => {
	const offset = Number(req.headers['upload-offset'])
	if (offset !== video.uploadOffset) {
		res.writeHead(409, headers)
		res.end('offset mismatch')
		return
	}
	const chunk = await readBody(req)
	const isLast = offset + chunk.length >= length
	if (
		state.settings.enforceTusChunkMultiple &&
		!isLast &&
		chunk.length % TUS_CHUNK_MULTIPLE !== 0
	) {
		res.writeHead(400, headers)
		res.end('chunk size must be a multiple of 256KiB')
		return
	}
	video.uploadOffset = Math.min(offset + chunk.length, length)
	video.size = video.uploadOffset
	if (video.uploadOffset >= length) {
		state.onUploaded(video)
	}
	res.writeHead(204, { ...headers, 'upload-offset': String(video.uploadOffset) })
	res.end()
}

const end = (res: ServerResponse, status: number, headers: Record<string, string>): true => {
	res.writeHead(status, headers)
	res.end()
	return true
}

/** @description `HEAD`/`PATCH`/`DELETE /tus/:uid`; other methods fall through. */
const tusUpload: CloudflareHandler = async (route) => {
	const { method, res, state, url } = route
	const match = /^\/tus\/(?<uid>[a-f0-9]+)$/u.exec(url.pathname)
	if (match?.groups?.uid === undefined) {
		return false
	}
	const video = state.videos.get(match.groups.uid)
	if (video?.uploadLength === undefined) {
		return end(res, 404, CORS)
	}
	const headers = {
		...CORS,
		'tus-resumable': '1.0.0',
		'upload-length': String(video.uploadLength),
		'upload-offset': String(video.uploadOffset),
	}
	if (method === 'HEAD') {
		return end(res, 200, { ...headers, 'cache-control': 'no-store' })
	}
	if (method === 'PATCH') {
		await tusPatch(route, { length: video.uploadLength, video }, headers)
		return true
	}
	if (method === 'DELETE') {
		// Tus termination: a cancelled upload is discarded.
		state.videos.delete(video.uid)
		return end(res, 204, { ...CORS, 'tus-resumable': '1.0.0' })
	}
	return false
}

export const UPLOAD_ROUTES: readonly CloudflareHandler[] = [basicUpload, tusUpload]
