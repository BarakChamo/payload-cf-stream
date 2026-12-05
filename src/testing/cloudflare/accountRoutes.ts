/** @description Account-level Stream API routes: creating and listing videos, keys, the webhook. */
import { randomBytes } from 'node:crypto'

import { decodeTusMetadata } from '../../providers/cloudflare/tus.js'
import type { StreamVideo } from '../../providers/cloudflare/types.js'
import { generateRsaKeyPair, sendJson } from '../shared/http.js'
import { BAD_REQUEST, CORS, envelope, failure, NOT_FOUND } from './http.js'
import type { CloudflareApiHandler, CloudflareApiRoute } from './http.js'
import { publicVideo } from './state.js'
import type { CloudflareState } from './state.js'
import { watermarkRoutes } from './watermarks.js'

const headerString = (value: string | string[] | undefined): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The video settings a tus creation request carries in its `Upload-Metadata`. */
const tusSettings = (
	state: CloudflareState,
	meta: Record<string, string | true>,
): Partial<StreamVideo> => {
	const text = (key: string): string | undefined => {
		const value = meta[key]
		return typeof value === 'string' ? value : undefined
	}
	const maxDuration = text('maxdurationseconds')
	const name = text('name')
	const origins = text('allowedorigins')
	const expiry = text('expiry')
	const deletion = text('scheduleddeletion')
	const thumbnailPct = text('thumbnailtimestamppct')
	const watermark = text('watermark')
	return {
		// A bare key (no value) decodes to `true`, which is not a number of seconds.
		maxDurationSeconds:
			meta.maxdurationseconds === true || (maxDuration !== undefined && maxDuration !== '')
				? Number(meta.maxdurationseconds)
				: null,
		meta: name === undefined ? {} : { name },
		requireSignedURLs: meta.requiresignedurls === true,
		...(origins === undefined ? {} : { allowedOrigins: origins.split(',') }),
		...(expiry === undefined ? {} : { uploadExpiry: expiry }),
		...(deletion === undefined ? {} : { scheduledDeletion: deletion }),
		...(thumbnailPct === undefined ? {} : { thumbnailTimestampPct: Number(thumbnailPct) }),
		...(watermark === undefined ? {} : { watermark: state.watermarkFor(watermark) }),
	}
}

/**
 * @description `POST /stream` with `Tus-Resumable` (tus creation). Basic server uploads use
 * `/direct_upload`.
 */
const createTus = ({ req, res, state }: CloudflareApiRoute): void => {
	const tusResumable = headerString(req.headers['tus-resumable'])
	if (tusResumable === undefined || tusResumable === '') {
		sendJson(res, 400, failure(BAD_REQUEST, 'Unsupported upload'))
		return
	}
	const length = Number(req.headers['upload-length'])
	if (!(length > 0)) {
		sendJson(res, 400, failure(BAD_REQUEST, 'Upload-Length required'))
		return
	}
	const meta = decodeTusMetadata(headerString(req.headers['upload-metadata']))
	const video = state.newVideo('pendingupload', {
		creator: headerString(req.headers['upload-creator']) ?? null,
		...tusSettings(state, meta),
	})
	video.uploadLength = length
	res.writeHead(201, {
		...CORS,
		location: `${state.baseUrl}/tus/${video.uid}`,
		'stream-media-id': video.uid,
		'tus-resumable': '1.0.0',
	})
	res.end()
}

const created = (v: StreamVideo): string => v.created ?? ''

/** @description `GET /stream`: filtered by creator, status and creation date, newest first. */
const listVideos = ({ res, state, url }: CloudflareApiRoute): void => {
	const params = url.searchParams
	const creator = params.get('creator')
	const status = params.get('status')
	const before = params.get('before')
	const after = params.get('after')
	const list = [...state.videos.values()].filter(
		(v) =>
			(creator === null || creator === '' || v.creator === creator) &&
			(status === null || status === '' || v.status?.state === status) &&
			(before === null || before === '' || created(v) < before) &&
			(after === null || after === '' || created(v) > after),
	)
	const direction = params.get('asc') === 'true' ? 1 : -1
	const sorted = list.toSorted((a, b) => (created(a) < created(b) ? -1 : 1) * direction)
	const limit = Number(params.get('limit') ?? 1000)
	sendJson(
		res,
		200,
		envelope(
			sorted.slice(0, limit).map((v) => publicVideo(v)),
			{ total: sorted.length },
		),
	)
}

const root: CloudflareApiHandler = (route) => {
	if (route.segments.length > 0) {
		return false
	}
	if (route.method === 'POST') {
		createTus(route)
		return true
	}
	if (route.method === 'GET') {
		listVideos(route)
		return true
	}
	return false
}

const directUpload: CloudflareApiHandler = ({ body, method, res, segments, state }) => {
	if (segments[0] !== 'direct_upload' || method !== 'POST') {
		return false
	}
	const video = state.newVideo('pendingupload')
	state.applySettings(video, body)
	video.uploadExpiry = typeof body.expiry === 'string' ? body.expiry : null
	sendJson(
		res,
		200,
		envelope({ uid: video.uid, uploadURL: `${state.baseUrl}/upload/${video.uid}` }),
	)
	return true
}

const copy: CloudflareApiHandler = ({ body, method, res, segments, state }) => {
	if (segments[0] !== 'copy' || method !== 'POST') {
		return false
	}
	if (typeof body.input !== 'string') {
		sendJson(res, 400, failure(BAD_REQUEST, 'input is required'))
		return true
	}
	const video = state.newVideo('downloading')
	state.applySettings(video, body)
	state.schedule(() => {
		if (state.videos.has(video.uid)) {
			state.onUploaded(video)
		}
	}, 10)
	sendJson(res, 200, envelope(publicVideo(video)))
	return true
}

/** @description Signing keys: `POST /keys`, `GET /keys`, `DELETE /keys/:id`. */
const keys: CloudflareApiHandler = ({ method, res, segments, state }) => {
	const [first, second] = segments
	if (first !== 'keys') {
		return false
	}
	if (method === 'POST' && second === undefined) {
		const { privateKey, publicKey } = generateRsaKeyPair()
		const id = randomBytes(16).toString('hex')
		state.keys.set(id, publicKey)
		const jwk = JSON.stringify(privateKey.export({ format: 'jwk' }))
		const pem = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
		sendJson(
			res,
			200,
			envelope({
				created: new Date().toISOString(),
				id,
				jwk: Buffer.from(jwk).toString('base64'),
				pem: Buffer.from(pem).toString('base64'),
			}),
		)
		return true
	}
	if (method === 'GET' && second === undefined) {
		sendJson(res, 200, envelope([...state.keys.keys()].map((id) => ({ id }))))
		return true
	}
	if (method === 'DELETE' && second !== undefined) {
		state.keys.delete(second)
		sendJson(res, 200, envelope(''))
		return true
	}
	return false
}

const webhook: CloudflareApiHandler = ({ body, method, res, segments, state }) => {
	if (segments[0] !== 'webhook') {
		return false
	}
	if (method === 'PUT') {
		state.webhook = {
			notificationUrl: String(body.notificationUrl),
			secret: randomBytes(16).toString('hex'),
		}
		sendJson(res, 200, envelope({ ...state.webhook, modified: new Date().toISOString() }))
		return true
	}
	if (method === 'GET') {
		if (state.webhook) {
			sendJson(res, 200, envelope(state.webhook))
		} else {
			sendJson(res, 404, failure(NOT_FOUND, 'Not Found'))
		}
		return true
	}
	if (method === 'DELETE') {
		state.webhook = null
		sendJson(res, 200, envelope(''))
		return true
	}
	return false
}

const storageUsage: CloudflareApiHandler = ({ method, res, segments, state }) => {
	if (segments[0] !== 'storage-usage' || method !== 'GET') {
		return false
	}
	const minutes = [...state.videos.values()].reduce(
		(sum, v) => sum + Math.max(v.duration ?? 0, 0) / 60,
		0,
	)
	sendJson(
		res,
		200,
		envelope({
			totalStorageMinutes: minutes,
			totalStorageMinutesLimit: 1000,
			videoCount: state.videos.size,
		}),
	)
	return true
}

export const ACCOUNT_ROUTES: readonly CloudflareApiHandler[] = [
	root,
	directUpload,
	copy,
	watermarkRoutes,
	keys,
	webhook,
	storageUsage,
]
