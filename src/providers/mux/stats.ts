import type { ProviderStats, StatsCapability, StatsQuery, VideoStats } from '../../core/stats.js'
import { fillSeries } from '../../core/stats.js'
import { isRecord, nonEmpty } from '../guards.js'
import type { MuxClient, MuxDataQuery } from './client.js'
import { MuxError } from './client.js'
import type {
	MuxEngagementHeatmap,
	MuxMetricBreakdown,
	MuxMetricOverall,
	MuxMetricTimeseries,
} from './types.js'

/**
 * @description Viewing stats from Mux Data. Views are counted by the player (a Mux Data SDK reports
 * them), so only players running one show up: Mux Player has it built in, hls.js and others need
 * `mux-embed`.
 *
 * @see https://www.mux.com/docs/api-reference/data
 */
export const MUX_STATS_CAPABILITY = {
	granularities: ['day', 'hour'],
	// Mux Data keeps 100 days of history (the API refuses older timeframes).
	historyDays: 100,
	library: true,
	metrics: ['countries', 'retention', 'uniqueViewers', 'views', 'watchTime'],
} as const satisfies Exclude<StatsCapability, false>

const SDK_NOTE =
	'Only players running a Mux Data SDK are counted (Mux Player has it built in; with hls.js or others, add mux-embed).'

const MUX_STATS_DEFINITIONS: VideoStats['definitions'] = {
	uniqueViewers: `Distinct viewers (Mux Data viewer ids, one per browser or device unless the player sets a viewer id) with a view starting in the range. ${SDK_NOTE}`,
	views: `Views started in the range (Mux Data "Views"): a view begins when a viewer starts playback. ${SDK_NOTE}`,
	watchTime: `Playing time (Mux Data "Playing Time"): time the video was actually playing, not counting startup, rebuffering, seeking or pauses. ${SDK_NOTE}`,
}

/**
 * @description The Data API timeframe of a query: epoch seconds with both ends inclusive (Mux
 * extends the end to the end of its bucket, so the exclusive `to` becomes the second before it).
 */
export const muxTimeframe = (query: StatsQuery): [number, number] => [
	Math.floor(query.from.getTime() / 1000),
	Math.ceil(query.to.getTime() / 1000) - 1,
]

const num = (value: unknown): number => {
	const n = typeof value === 'string' ? Number(value) : value
	return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * @description Timeseries rows (`[bucket start, value, views]`) → bucket start (ISO, as the core
 * keys buckets) → value.
 */
export const muxTimeseriesValues = (
	rows: MuxMetricTimeseries['data'] | undefined,
): Map<string, number> => {
	const out = new Map<string, number>()
	for (const row of rows ?? []) {
		const time = new Date(String(row[0]))
		if (!Number.isNaN(time.getTime())) {
			const t = time.toISOString()
			out.set(t, (out.get(t) ?? 0) + num(row[1]))
		}
	}
	return out
}

/** @description Milliseconds (Mux reports playing time in ms) → whole seconds. */
const seconds = (ms: number): number => Math.round(ms / 1000)

/**
 * @description A `group_by=country` breakdown of `views` → countries (ISO 3166-1 alpha-2), most
 * watched first.
 */
export const muxCountries = (
	rows: MuxMetricBreakdown['data'] | undefined,
): NonNullable<VideoStats['countries']> => {
	const byCountry = new Map<string, { views: number; watchMs: number }>()
	for (const row of rows ?? []) {
		// Provider JSON: anything but a string can't be a country code.
		const field: unknown = row.field
		const country = typeof field === 'string' ? field.toUpperCase() : ''
		if (/^[A-Z]{2}$/u.test(country)) {
			const entry = byCountry.get(country) ?? { views: 0, watchMs: 0 }
			entry.views += num(row.views ?? row.value)
			entry.watchMs += num(row.total_playing_time)
			byCountry.set(country, entry)
		}
	}
	return [...byCountry]
		.filter(([, v]) => v.views > 0 || v.watchMs > 0)
		.toSorted(([a, x], [b, y]) => y.views - x.views || y.watchMs - x.watchMs || a.localeCompare(b))
		.map(([country, v]) => ({ country, views: v.views, watchTimeSeconds: seconds(v.watchMs) }))
}

/**
 * @description An engagement heatmap → retention (0–1 at evenly spaced points). Mux's values are
 * relative engagement; values above 1 are scaled to the peak. `undefined` when there is nothing to
 * show (no views yet: Mux answers all zeros).
 */
export const muxRetention = (
	heatmap: MuxEngagementHeatmap['data'] | undefined,
): number[] | undefined => {
	const values = (heatmap?.heatmap ?? heatmap?.value ?? []).map((v) => num(v))
	const peak = Math.max(0, ...values)
	if (values.length === 0 || peak === 0 || heatmap?.total_views === 0) {
		return undefined
	}
	const scale = Math.max(peak, 1)
	return values.map((v) => Math.round((v / scale) * 10_000) / 10_000)
}

const sum = (values: Map<string, number>): number => [...values.values()].reduce((a, b) => a + b, 0)

/** @description The `value` of an `overall` answer (provider JSON: `data` may be missing). */
const overallValue = (answer: MuxMetricOverall | undefined): number => {
	const data: unknown = answer?.data
	return num(isRecord(data) ? data.value : undefined)
}

/** @description The neutral result from the Data API answers. */
export const muxStatsResult = (
	query: StatsQuery,
	answers: {
		countries?: MuxMetricBreakdown
		heatmap?: MuxEngagementHeatmap | null
		playingTime?: MuxMetricTimeseries
		uniqueViewers?: MuxMetricOverall
		views?: MuxMetricTimeseries
	},
): VideoStats => {
	const views = muxTimeseriesValues(answers.views?.data)
	const playingMs = muxTimeseriesValues(answers.playingTime?.data)
	const buckets = new Map<string, { views?: number; watchTimeSeconds?: number }>()
	for (const [t, v] of views) {
		buckets.set(t, { ...buckets.get(t), views: v })
	}
	for (const [t, ms] of playingMs) {
		buckets.set(t, { ...buckets.get(t), watchTimeSeconds: seconds(ms) })
	}
	const series = fillSeries(query, buckets, { views: true, watchTime: true })
	const retention = muxRetention(answers.heatmap?.data)
	return {
		countries: muxCountries(answers.countries?.data),
		definitions: MUX_STATS_DEFINITIONS,
		from: query.from.toISOString(),
		granularity: query.granularity,
		...(retention ? { retention } : {}),
		series,
		to: query.to.toISOString(),
		totals: {
			uniqueViewers: overallValue(answers.uniqueViewers),
			views: sum(views),
			watchTimeSeconds: seconds(sum(playingMs)),
		},
	}
}

/** @description A Data API refusal (401/403) as a clear error: the token needs Mux Data read access. */
export const muxDataAccessError = (err: unknown): unknown => {
	if (err instanceof MuxError && (err.status === 401 || err.status === 403)) {
		return new MuxError(
			`Mux refused the Data API request (HTTP ${err.status}): viewing stats need an access token with "Mux Data" read permission. ` +
				'Permissions cannot be added to an existing token: create a new one in the Mux dashboard (Settings → Access Tokens) ' +
				'with Mux Video and Mux Data permissions, and replace MUX_TOKEN_ID and MUX_TOKEN_SECRET.',
			403,
			{ messages: err.messages, type: err.type },
		)
	}
	return err
}

/**
 * @description Viewing stats through `client`: at most five Data API calls per query, two at a time (Mux allows
 * about 5 requests a second; `MuxClient` retries 429s).
 */
export const createMuxStats = (client: MuxClient): Required<ProviderStats> => {
	const fetchStats = async (query: StatsQuery, assetId?: string): Promise<VideoStats> => {
		const timeframe = muxTimeframe(query)
		const video = nonEmpty(assetId)
		const base: MuxDataQuery = {
			...(video === undefined ? {} : { filters: [`asset_id:${video}`] }),
			timeframe,
		}
		const series: MuxDataQuery = { ...base, group_by: query.granularity }
		try {
			const [views, playingTime] = await Promise.all([
				client.dataMetric('views', 'timeseries', series),
				client.dataMetric('playing_time', 'timeseries', series),
			])
			const [uniqueViewers, countries] = await Promise.all([
				client.dataMetric('unique_viewers', 'overall', base),
				client.dataMetric('views', 'breakdown', {
					...base,
					group_by: 'country',
					limit: 250,
					order_by: 'views',
					order_direction: 'desc',
				}),
			])
			// The heatmap is in beta: leave retention out when it isn't available.
			const heatmap =
				video === undefined
					? null
					: await client.engagementHeatmap(video, timeframe).catch((error: unknown) => {
							if (error instanceof MuxError) {
								return null
							}
							throw error
						})
			return muxStatsResult(query, { countries, heatmap, playingTime, uniqueViewers, views })
		} catch (error) {
			throw muxDataAccessError(error)
		}
	}
	return {
		library: async (query) => fetchStats(query),
		video: async (ref, query) => fetchStats(query, ref.assetId),
	}
}
