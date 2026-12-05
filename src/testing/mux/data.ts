/**
 * @description The Mux Data endpoints the provider reads stats from (`/data/v1/…`), with
 * `FAKE_MUX_DATA`'s audience.
 */
import type { ServerResponse } from 'node:http'

import { sendJson } from '../shared/http.js'
import { sendError } from './http.js'
import type { MuxRoute } from './http.js'

const HOUR_SECONDS = 3600
const DAY_SECONDS = 86_400

/**
 * @description The fake's Mux Data audience, per asset: one view starting every hour, alternating
 * between countries (US, US, GB), each playing for 30 seconds, and one unique viewer per UTC day
 * with views. Library metrics add up every asset the fake holds; an unknown asset has no views (as
 * at Mux).
 */
export const FAKE_MUX_DATA = {
	countries: ['US', 'US', 'GB'],
	playingTimeMsPerView: 30_000,
	viewsPerHour: 1,
} as const

/** @description Mux's ISO bucket start: no milliseconds. */
const muxIso = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')

/** @description Starts of the hours in `[from, to]`. */
const hours = (from: number, to: number): number[] => {
	const out: number[] = []
	for (let h = Math.ceil(from / HOUR_SECONDS) * HOUR_SECONDS; h <= to; h += HOUR_SECONDS) {
		out.push(h)
	}
	return out
}

/** @description A Data request once its timeframe and filters are read. */
interface DataQuery {
	/** @description How many assets the metrics cover. */
	assets: number
	end: number
	groupBy: null | string
	res: ServerResponse
	start: number
	unit: number
	url: URL
}

const sendEnvelope = (query: DataQuery, data: unknown, rows: null | number): void => {
	sendJson(query.res, 200, {
		data,
		meta: { aggregation: 'view_start', granularity: query.groupBy ?? 'day' },
		timeframe: [query.start, query.end],
		total_row_count: rows,
	})
}

const viewsIn = (query: DataQuery, from: number, to: number): number =>
	hours(from, to).length * FAKE_MUX_DATA.viewsPerHour * query.assets

/** @description A metric's value over `[from, to]`. */
const metricValue = (query: DataQuery, id: string, from: number, to: number): number => {
	const views = viewsIn(query, from, to)
	if (id === 'unique_viewers') {
		const days = new Set(hours(from, to).map((h) => Math.floor(h / DAY_SECONDS)))
		return views ? days.size * query.assets : 0
	}
	return id === 'playing_time' ? views * FAKE_MUX_DATA.playingTimeMsPerView : views
}

const overall = (query: DataQuery, id: string): void => {
	const views = viewsIn(query, query.start, query.end)
	const playing = views ? views * FAKE_MUX_DATA.playingTimeMsPerView : null
	sendEnvelope(
		query,
		{
			global_value: null,
			total_playing_time: playing,
			total_views: views,
			total_watch_time: playing,
			value: metricValue(query, id, query.start, query.end),
		},
		null,
	)
}

const timeseries = (query: DataQuery, id: string): void => {
	if (query.groupBy !== 'day' && query.groupBy !== 'hour') {
		sendError(query.res, 400, 'bad_request', 'group_by must be set')
		return
	}
	const rows: (null | number | string)[][] = []
	for (let t = query.start; t <= query.end; t += query.unit) {
		const to = t + query.unit - 1
		const views = viewsIn(query, t, to)
		rows.push([muxIso(t), views ? metricValue(query, id, t, to) : null, views || null])
	}
	sendEnvelope(query, rows, rows.length)
}

const breakdown = (query: DataQuery, id: string): void => {
	if (query.groupBy !== 'country') {
		sendError(query.res, 400, 'bad_request', 'The fake breaks down by country only')
		return
	}
	const { countries } = FAKE_MUX_DATA
	const byCountry = new Map<string, number>()
	for (const h of hours(query.start, query.end)) {
		const country = countries[(h / HOUR_SECONDS) % countries.length] ?? 'US'
		byCountry.set(
			country,
			(byCountry.get(country) ?? 0) + FAKE_MUX_DATA.viewsPerHour * query.assets,
		)
	}
	const limit = Number(query.url.searchParams.get('limit') ?? 25)
	const rows = [...byCountry]
		.filter(([, views]) => views > 0)
		.toSorted(([, a], [, b]) => b - a)
		.slice(0, limit)
		.map(([field, views]) => {
			const ms = views * FAKE_MUX_DATA.playingTimeMsPerView
			return {
				field,
				negative_impact: 0,
				total_playing_time: ms,
				total_watch_time: ms,
				value: id === 'playing_time' ? ms : views,
				views,
			}
		})
	sendEnvelope(query, rows, rows.length)
}

/**
 * @description Engagement falls from everyone at the start to 60% at the end; an asset without
 * views is all zeros.
 */
const heatmap = (query: DataQuery, assetId: string, known: boolean): void => {
	const values = Array.from({ length: known ? 10 : 100 }, (_v, i) =>
		known ? 1 - i * (0.4 / 9) : 0,
	)
	sendEnvelope(query, { asset_id: assetId, heatmap: values }, null)
}

const METRICS = new Set(['playing_time', 'unique_viewers', 'views'])

/** @description Reads the timeframe; null (after answering 400) when it is invalid. */
const readTimeframe = (url: URL, res: ServerResponse): [number, number] | null => {
	const [from, to, ...rest] = url.searchParams.getAll('timeframe[]').map(Number)
	if (
		from === undefined ||
		to === undefined ||
		rest.length > 0 ||
		!Number.isInteger(from) ||
		!Number.isInteger(to) ||
		from > to
	) {
		sendError(res, 400, 'bad_request', 'Invalid timeframe value provided')
		return null
	}
	return [from, to]
}

const assetFilterOf = (url: URL): string | undefined =>
	url.searchParams
		.getAll('filters[]')
		.map((f) => /^asset_id:(?<id>.+)$/u.exec(f)?.groups?.id)
		.find((id) => id !== undefined && id !== '')

export const routeData = ({ req, res, state, url }: MuxRoute): void => {
	if (req.headers.authorization !== state.basicAuth) {
		sendError(res, 401, 'unauthorized', 'Unauthorized request')
		return
	}
	if (!state.dataAccess) {
		const message = 'This access token does not have permission to access this resource'
		sendError(res, 403, 'forbidden', message)
		return
	}
	const frame = readTimeframe(url, res)
	if (!frame) {
		return
	}
	const assetFilter = assetFilterOf(url)
	const filtered = state.assets.has(assetFilter ?? '') ? 1 : 0
	const groupBy = url.searchParams.get('group_by')
	const unit = groupBy === 'hour' ? HOUR_SECONDS : DAY_SECONDS
	const query: DataQuery = {
		assets: assetFilter === undefined ? state.assets.size : filtered,
		// Like Mux: the timeframe is snapped to whole buckets, the end extended to the end of its bucket.
		end: Math.floor(frame[1] / unit) * unit + unit - 1,
		groupBy,
		res,
		start: Math.floor(frame[0] / unit) * unit,
		unit,
		url,
	}
	const heatmapMatch = /^\/data\/v1\/engagement\/assets\/(?<id>[^/]+)\/heatmap$/u.exec(url.pathname)
	if (heatmapMatch?.groups?.id !== undefined) {
		const assetId = decodeURIComponent(heatmapMatch.groups.id)
		heatmap(query, assetId, state.assets.has(assetId))
		return
	}
	const metric =
		/^\/data\/v1\/metrics\/(?<id>[a-z_]+)\/(?<view>overall|timeseries|breakdown)$/u.exec(
			url.pathname,
		)
	const { id, view } = metric?.groups ?? {}
	if (id === undefined || !METRICS.has(id)) {
		sendError(res, 404, 'not_found', 'Not Found')
		return
	}
	if (view === 'overall') {
		overall(query, id)
	} else if (view === 'timeseries') {
		timeseries(query, id)
	} else {
		breakdown(query, id)
	}
}
