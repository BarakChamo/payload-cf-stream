/**
 * @description `GET /library/{id}/statistics`, like Bunny: whole UTC days from `dateFrom` through
 * `dateTo`, daily or hourly, at most a year back. Deterministic: every finished video gets one view
 * and `FAKE_BUNNY_WATCH_SECONDS` of watch time per hour, two thirds of views from the US and a
 * third from Germany (by hour, rounded down).
 */
import { BUNNY_VIDEO_STATUS } from '../../providers/bunny/types.js'
import { json, sendStatus } from './http.js'
import type { BunnyHandler } from './http.js'

/** @description Watch time per view in the fake's statistics, in seconds (Bunny's unit). */
export const FAKE_BUNNY_WATCH_SECONDS = 30

const DAY = 86_400_000
const HOUR = 3_600_000

/** @description Bunny reads a date without a time zone as UTC. */
const parseDate = (value: string): number =>
	Date.parse(/[zZ]|[+-]\d\d:\d\d$/u.test(value) || !value.includes('T') ? value : `${value}Z`)

/**
 * @description The start of the UTC day of a date parameter, or of `fallback` when absent or
 * invalid.
 */
const day = (value: null | string, fallback: number): number => {
	const t = value === null || value === '' ? Number.NaN : parseDate(value)
	return Math.floor((Number.isNaN(t) ? fallback : t) / DAY) * DAY
}

const charts = (from: number, to: number, videos: number, hourly: boolean) => {
	const step = hourly ? HOUR : DAY
	const perBucket = hourly ? 1 : 24
	const viewsChart: Record<string, number> = {}
	const watchTimeChart: Record<string, number> = {}
	for (let t = from; t < to + DAY; t += step) {
		const key = new Date(t).toISOString().replace(/\.\d{3}Z$/u, 'Z')
		viewsChart[key] = videos * perBucket
		watchTimeChart[key] = videos * perBucket * FAKE_BUNNY_WATCH_SECONDS
	}
	return { viewsChart, watchTimeChart }
}

export const statistics: BunnyHandler = async ({ method, req, res, state, url }) => {
	if (url.pathname !== `/library/${state.settings.libraryId}/statistics` || method !== 'GET') {
		return false
	}
	if (req.headers.accesskey !== state.settings.apiKey) {
		return sendStatus(res, 401, 'Authorization has been denied for this request.')
	}
	const params = url.searchParams
	const now = Date.now()
	const earliest = day(null, now - 365 * DAY)
	const to = day(params.get('dateTo'), now)
	if (to < earliest) {
		return sendStatus(res, 400, 'Cannot request statistics older than 1 year.')
	}
	const from = Math.max(earliest, day(params.get('dateFrom'), now - 30 * DAY))
	const guid = params.get('videoGuid')
	const anyVideo = guid === null || guid === ''
	if (!anyVideo && !state.videos.has(guid)) {
		return json(res, 404, { status: 404, title: 'Not Found' })
	}
	const videos = [...state.videos.values()].filter(
		(v) => (anyVideo || v.guid === guid) && v.status === BUNNY_VIDEO_STATUS.Finished,
	).length
	const { viewsChart, watchTimeChart } = charts(from, to, videos, params.get('hourly') === 'true')
	const views = Object.values(viewsChart).reduce((a, b) => a + b, 0)
	const de = Math.floor(views / 3)
	const byCountry = (n: number) => (views ? { DE: n * de, US: n * (views - de) } : {})
	return json(res, 200, {
		countryViewCounts: byCountry(1),
		countryWatchTime: byCountry(FAKE_BUNNY_WATCH_SECONDS),
		engagementScore: !anyVideo && views ? 50 : -1,
		viewsChart,
		watchTimeChart,
	})
}
