/** @description The Stream API (`/library/:libraryId/videos/…`). */
import type { BunnyMetaTag } from '../../providers/bunny/types.js'
import { BUNNY_VIDEO_STATUS, BUNNY_WEBHOOK_STATUS } from '../../providers/bunny/types.js'
import { isRecord, readBody } from '../shared/http.js'
import { json, sendStatus } from './http.js'
import type { BunnyApiHandler, BunnyApiRoute, BunnyHandler, VideoHandler } from './http.js'
import { publicVideo } from './state.js'
import type { FakeVideo } from './types.js'
import { VIDEO_ROUTES } from './videoRoutes.js'

const nonEmptyString = (value: unknown): value is string =>
	typeof value === 'string' && value !== ''

const isMetaTags = (value: unknown): value is BunnyMetaTag[] =>
	Array.isArray(value) &&
	value.every(
		(tag) =>
			isRecord(tag) &&
			['property', 'value'].every((key) => {
				const field = tag[key]
				return field === undefined || field === null || typeof field === 'string'
			}),
	)

/** @description `POST /videos { title, collectionId? }`. */
const create: BunnyApiHandler = ({ body, method, res, segments, state }) => {
	if (segments.length > 0 || method !== 'POST') {
		return false
	}
	if (!nonEmptyString(body.title)) {
		return sendStatus(res, 400, 'The Title field is required.')
	}
	const collectionId = typeof body.collectionId === 'string' ? body.collectionId : null
	const video = state.newVideo(body.title, { collectionId })
	return json(res, 200, publicVideo(video))
}

const byNewest = (a: FakeVideo, b: FakeVideo): number => {
	if (a.dateUploaded === b.dateUploaded) {
		return 0
	}
	return a.dateUploaded < b.dateUploaded ? 1 : -1
}

/** @description `GET /videos?search&collection&page&itemsPerPage`: newest first. */
const list: BunnyApiHandler = ({ method, res, segments, state, url }) => {
	if (segments.length > 0 || method !== 'GET') {
		return false
	}
	const params = url.searchParams
	const search = params.get('search') ?? ''
	const collection = params.get('collection') ?? ''
	const matches = (v: FakeVideo) =>
		(search === '' || v.title.toLowerCase().includes(search.toLowerCase()) || v.guid === search) &&
		(collection === '' || v.collectionId === collection)
	const videos = [...state.videos.values()].filter((v) => matches(v)).toSorted(byNewest)
	const page = Math.max(1, Number(params.get('page') ?? 1))
	const requested = Math.max(Number(params.get('itemsPerPage') ?? 100), 1)
	const perPage = Math.min(requested, state.settings.maxItemsPerPage)
	const items = videos.slice((page - 1) * perPage, page * perPage).map((v) => publicVideo(v))
	return json(res, 200, {
		currentPage: page,
		items,
		itemsPerPage: perPage,
		totalItems: videos.length,
	})
}

/** @description The title of a fetched video: the URL's file name, by default. */
const fetchedTitle = (body: Record<string, unknown>, url: string): string => {
	if (nonEmptyString(body.title)) {
		return body.title
	}
	const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
	return name === '' ? 'Fetched Video' : name
}

/** @description `POST /videos/fetch { url, title? }`: Bunny downloads the file itself. */
const fetchVideo: BunnyApiHandler = ({ body, method, res, segments, state, url }) => {
	if (segments[0] !== 'fetch' || segments.length > 1 || method !== 'POST') {
		return false
	}
	if (typeof body.url !== 'string' || !/^https?:\/\//u.test(body.url)) {
		return sendStatus(res, 400, 'Invalid URL')
	}
	const video = state.newVideo(fetchedTitle(body, body.url), {
		collectionId: url.searchParams.get('collectionId'),
	})
	state.schedule(() => {
		if (state.videos.has(video.guid)) {
			state.onUploaded(video)
		}
	}, 10)
	return sendStatus(res, 200, 'OK')
}

const update = ({ body, res }: BunnyApiRoute, video: FakeVideo): true => {
	if (nonEmptyString(body.title)) {
		video.title = body.title
	}
	if (isMetaTags(body.metaTags)) {
		video.metaTags = body.metaTags
	}
	if (typeof body.collectionId === 'string') {
		video.collectionId = body.collectionId === '' ? null : body.collectionId
	}
	return sendStatus(res, 200, 'OK')
}

/** @description `GET`, `POST` (update), `PUT` (upload the file) and `DELETE /videos/:guid`. */
const video: VideoHandler = (route, found) => {
	const { method, rawBody, res, segments, state } = route
	if (segments[1] !== undefined) {
		return false
	}
	if (method === 'GET') {
		return json(res, 200, publicVideo(found))
	}
	if (method === 'POST') {
		return update(route, found)
	}
	if (method === 'PUT') {
		// Unverified on Bunny whether a second PUT replaces the file; the fake only accepts the first.
		if (found.status !== BUNNY_VIDEO_STATUS.Created || rawBody.length === 0) {
			return sendStatus(res, 400, 'The video has already been uploaded')
		}
		found.storageSize = rawBody.length
		state.onUploaded(found)
		return sendStatus(res, 200, 'OK')
	}
	if (method === 'DELETE') {
		state.videos.delete(found.guid)
		void state.sendWebhook(found, BUNNY_WEBHOOK_STATUS.VideoDeleted)
		return sendStatus(res, 200, 'OK')
	}
	return false
}

const ROOT_ROUTES: readonly BunnyApiHandler[] = [create, list, fetchVideo]
const ALL_VIDEO_ROUTES: readonly VideoHandler[] = [video, ...VIDEO_ROUTES]

const parseBody = (contentType: string, rawBody: Buffer): Record<string, unknown> => {
	if (!contentType.includes('application/json') || rawBody.length === 0) {
		return {}
	}
	const parsed: unknown = JSON.parse(rawBody.toString('utf8'))
	return isRecord(parsed) ? parsed : {}
}

/** @description Every other request: the Stream API, or 404. */
export const routeApi: BunnyHandler = async (route) => {
	const { req, res, state, url } = route
	const prefix = `/library/${state.settings.libraryId}/videos`
	if (!url.pathname.startsWith(prefix)) {
		return sendStatus(res, 404, 'Not Found')
	}
	if (req.headers.accesskey !== state.settings.apiKey) {
		return sendStatus(res, 401, 'Authorization has been denied for this request.')
	}
	const segments = url.pathname
		.slice(prefix.length)
		.split('/')
		.filter((s) => s !== '')
		.map((s) => decodeURIComponent(s))
	const rawBody = await readBody(req)
	const body = parseBody(req.headers['content-type'] ?? '', rawBody)
	const api: BunnyApiRoute = { ...route, body, rawBody, segments }
	if (ROOT_ROUTES.some((handler) => handler(api))) {
		return true
	}
	const [guid] = segments
	const found = guid === undefined ? undefined : state.videos.get(guid)
	if (!found) {
		return sendStatus(res, 404, 'Video not found')
	}
	if (!ALL_VIDEO_ROUTES.some((handler) => handler(api, found))) {
		sendStatus(res, 404, 'Not Found')
	}
	return true
}
