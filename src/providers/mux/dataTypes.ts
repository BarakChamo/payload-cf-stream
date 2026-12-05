/**
 * @description Mux Data (viewing stats) response types.
 * https://www.mux.com/docs/api-reference/data.
 */

/**
 * @description `meta` and `timeframe` (epoch seconds, as Mux snapped them to its buckets) of a Data
 * API response.
 */
interface MuxDataEnvelope<T> {
	data: T
	meta?: { aggregation?: string; granularity?: string }
	timeframe?: number[]
	total_row_count?: null | number
}

/**
 * @description `GET /data/v1/metrics/{metric}/overall`. `total_playing_time` and `total_watch_time`
 * are milliseconds.
 */
export type MuxMetricOverall = MuxDataEnvelope<{
	global_value?: null | number
	total_playing_time?: null | number
	total_views?: null | number
	total_watch_time?: null | number
	value?: null | number
}>

/**
 * @description `GET /data/v1/metrics/{metric}/timeseries`: rows of `[bucket start (ISO), value,
 * views with a value]`, the numbers sometimes as strings, `null` for empty buckets.
 */
export type MuxMetricTimeseries = MuxDataEnvelope<(null | number | string)[][]>

/**
 * @description `GET /data/v1/metrics/{metric}/breakdown`: one row per value of `group_by`
 * (`field`).
 */
export type MuxMetricBreakdown = MuxDataEnvelope<
	{
		field?: null | string
		negative_impact?: number
		total_playing_time?: null | number
		total_watch_time?: null | number
		value?: null | number
		views?: null | number
	}[]
>

/**
 * @description `GET /data/v1/engagement/assets/{id}/heatmap` (beta): engagement per evenly spaced
 * slice of the video. The API reference names the array `heatmap`; the guide shows `value` and
 * `total_views`.
 */
export type MuxEngagementHeatmap = MuxDataEnvelope<{
	asset_id?: null | string
	heatmap?: number[]
	total_views?: null | number
	value?: number[]
}>
