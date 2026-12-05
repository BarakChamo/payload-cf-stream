/**
 * @description `PUT /upload/:id`: the one-time direct upload URL (single PUT, or chunks with
 * Content-Range).
 */
import type { ServerResponse } from 'node:http'

import { MUX_CHUNK_MULTIPLE } from '../../providers/mux/client.js'
import { readBody } from '../shared/http.js'
import { CORS } from './http.js'
import type { MuxHandler } from './http.js'
import type { MuxState } from './state.js'
import type { FakeUpload } from './types.js'

const answer = (
	res: ServerResponse,
	status: number,
	body?: string,
	headers: Record<string, string> = {},
): true => {
	res.writeHead(status, { ...CORS, ...headers })
	res.end(body)
	return true
}

/** @description A chunk sent with `Content-Range: bytes start-end/total`. */
const putChunk = (
	state: MuxState,
	res: ServerResponse,
	upload: FakeUpload,
	chunk: { body: Buffer; range: string },
): true => {
	const match = /^bytes (?<start>\d+)-(?<end>\d+)\/(?<total>\d+)$/u.exec(chunk.range)
	if (!match?.groups) {
		return answer(res, 400, 'Invalid Content-Range')
	}
	const start = Number(match.groups.start)
	const end = Number(match.groups.end)
	const total = Number(match.groups.total)
	const { length } = chunk.body
	// A gap is an error; bytes received twice (a chunk resent after a pause) are ignored, as Google
	// Cloud Storage (behind Mux's upload URLs) does.
	if (start > upload.received || end < start || end >= total || end - start + 1 !== length) {
		return answer(res, 400, 'Content-Range does not match the bytes received so far')
	}
	const last = end + 1 === total
	if (state.settings.enforceChunkMultiple && !last && length % MUX_CHUNK_MULTIPLE !== 0) {
		return answer(res, 400, 'Chunks must be a multiple of 256 KiB')
	}
	upload.received = Math.max(upload.received, end + 1)
	if (upload.received < total) {
		return answer(res, 308, undefined, { range: `bytes=0-${upload.received - 1}` })
	}
	state.completeUpload(upload)
	return answer(res, 200)
}

export const directUpload: MuxHandler = async ({ method, req, res, state, url }) => {
	const match = /^\/upload\/(?<id>[^/]+)$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || method !== 'PUT') {
		return false
	}
	const upload = state.uploads.get(decodeURIComponent(match.groups.id))
	if (!upload) {
		return answer(res, 404, 'Not Found')
	}
	if (upload.status !== 'waiting') {
		return answer(res, 400, `Upload is ${upload.status}`)
	}
	const body = await readBody(req)
	const failure = state.uploadFailures.shift()
	if (failure === 'disconnect') {
		req.socket.destroy()
		return true
	}
	if (failure !== undefined) {
		return answer(res, failure, 'Simulated failure')
	}
	const range = req.headers['content-range']
	if (range === undefined || range === '') {
		upload.received = body.length
		state.completeUpload(upload)
		return answer(res, 200)
	}
	return putChunk(state, res, upload, { body, range })
}
