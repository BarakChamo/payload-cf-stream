/**
 * @description Viewing stats from Cloudflare's GraphQL Analytics API
 * (`streamMinutesViewedAdaptiveGroups`): minutes of video Cloudflare delivered, by day or hour and
 * by country. Cloudflare has no views or viewer counts for this dataset, so only watch time and
 * countries are reported.
 *
 * Limits (checked against a real account, December 2026): one query may span at most 32 days and
 * reach back at most 92 days; 300 queries per 5 minutes per user. Longer ranges are split into
 * 32-day chunks, all sent in one GraphQL request (two queries per chunk: series and countries).
 */
import type { StatsCapability, StatsPoint, StatsQuery, VideoStats } from '../../core/stats.js'
import { fillSeries } from '../../core/stats.js'
import { CloudflareStreamError } from './client.js'

const DAY = 86_400_000
/** @description The longest range one query may span (Cloudflare: 32 days). */
export const ANALYTICS_MAX_RANGE_MS = 32 * DAY
/**
 * @description Cloudflare keeps 92 days, measured from now. The core starts ranges on whole days (or hours), and
 * a day boundary 92 days back is already older than that, so the plugin asks for 91.
 */
export const ANALYTICS_HISTORY_DAYS = 91

export const CLOUDFLARE_STATS_CAPABILITY: Exclude<StatsCapability, false> = {
	granularities: ['day', 'hour'],
	historyDays: ANALYTICS_HISTORY_DAYS,
	library: true,
	metrics: ['countries', 'watchTime'],
}

export const WATCH_TIME_DEFINITION =
	"Minutes of video delivered by Cloudflare's CDN to any player (HLS, DASH or WebRTC), from sampled analytics: close to, but not exactly, the minutes Cloudflare bills"

const DATASET = 'streamMinutesViewedAdaptiveGroups'
/** @description More than any chunk has buckets (768 hours) or countries. */
const SERIES_LIMIT = 1000
const COUNTRY_LIMIT = 300

/** @description A row of `streamMinutesViewedAdaptiveGroups`. */
export interface MinutesViewedGroup {
	dimensions: { clientCountryName?: string; date?: string; datetimeHour?: string }
	sum: { minutesViewed: number }
}

export interface GraphqlError {
	extensions?: { code?: string }
	message: string
	path?: null | (number | string)[]
}

/**
 * @description Splits a query into consecutive ranges of at most 32 days (whole days or hours, like
 * the query).
 */
export const splitRange = (query: StatsQuery): { from: Date; to: Date }[] => {
	const out: { from: Date; to: Date }[] = []
	for (let t = query.from.getTime(); t < query.to.getTime(); t += ANALYTICS_MAX_RANGE_MS) {
		out.push({
			from: new Date(t),
			to: new Date(Math.min(t + ANALYTICS_MAX_RANGE_MS, query.to.getTime())),
		})
	}
	return out
}

/**
 * @description One GraphQL request for a query: per 32-day chunk `i`, `s<i>` (minutes per day or
 * hour) and `c<i>` (minutes per country, most first). With `uid`, one video; without, the whole
 * account.
 */
export const buildStatsRequest = (
	query: StatsQuery,
	{ accountTag, uid }: { accountTag: string; uid?: string },
): { query: string; variables: Record<string, string> } => {
	const time = query.granularity === 'hour' ? 'datetimeHour' : 'date'
	const variables: Record<string, string> = { accountTag }
	const params = ['$accountTag: string!']
	if (uid) {
		variables.uid = uid
		params.push('$uid: string!')
	}
	const nodes = splitRange(query).map(({ from, to }, i) => {
		variables[`from${i}`] = from.toISOString()
		variables[`to${i}`] = to.toISOString()
		params.push(`$from${i}: Time!`, `$to${i}: Time!`)
		const filter = `{ ${uid ? 'uid: $uid, ' : ''}datetime_geq: $from${i}, datetime_lt: $to${i} }`
		return [
			`s${i}: ${DATASET}(filter: ${filter}, limit: ${SERIES_LIMIT}, orderBy: [${time}_ASC]) { sum { minutesViewed } dimensions { ${time} } }`,
			`c${i}: ${DATASET}(filter: ${filter}, limit: ${COUNTRY_LIMIT}, orderBy: [sum_minutesViewed_DESC]) { sum { minutesViewed } dimensions { clientCountryName } }`,
		].join('\n')
	})
	return {
		query: `query VideoStats(${params.join(', ')}) {\n viewer { accounts(filter: { accountTag: $accountTag }) {\n${nodes.join('\n')}\n} }\n}`,
		variables,
	}
}

const seconds = (minutes: number) => Math.round(minutes * 60)
/** @description Cloudflare's unknown (`XX`) and Tor (`T1`) pseudo-countries aren't ISO codes. */
const isCountry = (code: string | undefined): code is string =>
	Boolean(code && /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1')

/**
 * @description Maps the account node of a {@link buildStatsRequest} response (chunks merged) to the
 * neutral shape.
 */
export const mapStatsResponse = (
	query: StatsQuery,
	account: Record<string, MinutesViewedGroup[] | null | undefined>,
): VideoStats => {
	const series = new Map<string, Omit<StatsPoint, 't'>>()
	const countries = new Map<string, number>()
	for (const [alias, groups] of Object.entries(account)) {
		for (const group of groups ?? []) {
			const minutes = group.sum?.minutesViewed ?? 0
			if (alias.startsWith('s')) {
				const bucket = group.dimensions.datetimeHour ?? group.dimensions.date
				if (bucket) {
					const t = new Date(bucket.length === 10 ? `${bucket}T00:00:00Z` : bucket).toISOString()
					const prev = series.get(t)?.watchTimeSeconds ?? 0
					series.set(t, { watchTimeSeconds: prev + seconds(minutes) })
				}
			} else if (alias.startsWith('c') && isCountry(group.dimensions.clientCountryName)) {
				const code = group.dimensions.clientCountryName
				countries.set(code, (countries.get(code) ?? 0) + minutes)
			}
		}
	}
	const points = fillSeries(query, series, { watchTime: true })
	return {
		countries: [...countries]
			.map(([country, minutes]) => ({ country, watchTimeSeconds: seconds(minutes) }))
			.sort(
				(a, b) => b.watchTimeSeconds - a.watchTimeSeconds || a.country.localeCompare(b.country),
			),
		definitions: { watchTime: WATCH_TIME_DEFINITION },
		from: query.from.toISOString(),
		granularity: query.granularity,
		series: points,
		to: query.to.toISOString(),
		totals: { watchTimeSeconds: points.reduce((sum, p) => sum + (p.watchTimeSeconds ?? 0), 0) },
	}
}

const PERMISSION_HINT =
	'Viewing stats need a Cloudflare API token with the Account Analytics: Read permission. Add it to your token, or set the `analyticsToken` option (CLOUDFLARE_STREAM_ANALYTICS_TOKEN) to a token that has it.'

/**
 * @description Turns GraphQL `errors` (sent with HTTP 200) or a failed response into a provider
 * error.
 */
export const analyticsError = (
	errors: GraphqlError[],
	httpStatus: number,
): CloudflareStreamError => {
	const detail = errors.map((e) => e.message).join('; ')
	const codes = new Set(errors.map((e) => e.extensions?.code))
	const unauthorized =
		httpStatus === 401 ||
		httpStatus === 403 ||
		codes.has('authz') ||
		codes.has('authn') ||
		errors.some((e) =>
			/not authorized|does not have access|authentication|unauthorized/i.test(e.message),
		)
	const messages = errors.map((e) => ({ code: 0, message: e.message }))
	if (unauthorized) {
		return new CloudflareStreamError(
			`Cloudflare Analytics refused the request (${detail || `HTTP ${httpStatus}`}). ${PERMISSION_HINT}`,
			403,
			messages,
		)
	}
	const status =
		errors.some((e) => /rate limit|budget depleted/i.test(e.message)) || httpStatus === 429
			? 429
			: httpStatus >= 400
				? httpStatus
				: 400
	return new CloudflareStreamError(
		`Cloudflare Analytics API error: ${detail || `HTTP ${httpStatus}`}`,
		status,
		messages,
	)
}

/** @description Reads viewing stats from Cloudflare's GraphQL Analytics API. */
export class StreamAnalytics {
	private readonly fetchImpl: typeof fetch

	constructor(
		private readonly options: {
			accountId: string
			fetch?: typeof fetch
			token: string
			url: string
		},
	) {
		this.fetchImpl = options.fetch ?? (async (...args) => globalThis.fetch(...args))
	}

	/** @description Stats of one video (`uid`), or of the account when `uid` is omitted. */
	async stats(query: StatsQuery, uid?: string): Promise<VideoStats> {
		const request = buildStatsRequest(query, { accountTag: this.options.accountId, uid })
		let response: Response
		try {
			response = await this.fetchImpl(this.options.url, {
				body: JSON.stringify(request),
				headers: {
					Authorization: `Bearer ${this.options.token}`,
					'Content-Type': 'application/json',
				},
				method: 'POST',
			})
		} catch (error) {
			const cause = error as Error & { cause?: { code?: string; message?: string } }
			throw new CloudflareStreamError(
				`Could not reach the Cloudflare Analytics API: ${cause.cause?.code ?? cause.cause?.message ?? cause.message}`,
				0,
			)
		}
		const text = await response.text()
		let body: {
			data?: null | { viewer?: { accounts?: Record<string, MinutesViewedGroup[]>[] } }
			errors?: GraphqlError[] | null
		} = {}
		try {
			body = JSON.parse(text) as typeof body
		} catch {
			// Not JSON: reported below
		}
		// Cloudflare's REST-style envelope (e.g. a rejected token) has `errors` with `code` and `message` too.
		const errors = body.errors ?? []
		if (!response.ok || errors.length > 0) {
			throw analyticsError(
				errors.length > 0 ? errors : [{ message: text.slice(0, 200) || `HTTP ${response.status}` }],
				response.status,
			)
		}
		const account = body.data?.viewer?.accounts?.[0]
		if (!account) {
			throw new CloudflareStreamError('Cloudflare Analytics returned no data for this account', 502)
		}
		return mapStatsResponse(query, account)
	}
}
