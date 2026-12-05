/** @description The GraphQL Analytics API (`POST /client/v4/graphql`), for Stream minutes viewed. */
import { readJsonObject, isRecord, sendJson } from '../shared/http.js'
import { failure } from './http.js'
import type { CloudflareHandler } from './http.js'
import type { CloudflareState } from './state.js'
import type { FakeMinutesViewed } from './types.js'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
/**
 * @description Cloudflare's limits for `streamMinutesViewedAdaptiveGroups`: 32 days per query, 92
 * days back.
 */
const ANALYTICS_MAX_RANGE_MS = 32 * DAY_MS
const ANALYTICS_RETENTION_MS = 92 * DAY_MS

type Dimension = 'clientCountryName' | 'date' | 'datetimeHour'
const DIMENSIONS: readonly Dimension[] = ['datetimeHour', 'date', 'clientCountryName']

interface Group {
	dimensions: Record<string, string>
	sum: { minutesViewed: number }
}

class GraphqlError extends Error {
	public readonly code: string

	public constructor(message: string, code: string) {
		super(message)
		this.name = 'GraphqlError'
		this.code = code
	}
}

const graphqlError = (message: string, code: string): Record<string, unknown> => ({
	data: null,
	errors: [{ extensions: { code }, message, path: null }],
})

/** @description The key a row is grouped under for a dimension. */
const groupKey = (row: FakeMinutesViewed, t: number, dimension: Dimension | undefined): string => {
	if (dimension === 'clientCountryName') {
		return row.country
	}
	const hour = new Date(Math.floor(t / HOUR_MS) * HOUR_MS).toISOString().replace('.000Z', 'Z')
	return dimension === 'date' ? hour.slice(0, 10) : hour
}

interface NodeQuery {
	dimension: Dimension | undefined
	from: number
	to: number
	uid: string | undefined
}

const groupRows = (state: CloudflareState, query: NodeQuery): Group[] => {
	const { dimension, from, to, uid } = query
	const groups = new Map<string, number>()
	for (const row of state.minutesViewed) {
		const t = new Date(row.time).getTime()
		const matches = (uid === undefined || uid === '' || row.uid === uid) && t >= from && t < to
		if (matches) {
			const key = groupKey(row, t, dimension)
			groups.set(key, (groups.get(key) ?? 0) + row.minutes)
		}
	}
	const rows = [...groups].map(([key, minutes]) => ({
		dimensions: { [String(dimension)]: key },
		sum: { minutesViewed: minutes },
	}))
	if (dimension === 'clientCountryName') {
		return rows.toSorted((a, b) => b.sum.minutesViewed - a.sum.minutesViewed)
	}
	const label = (group: Group) => String(group.dimensions[String(dimension)])
	return rows.toSorted((a, b) => (label(a) < label(b) ? -1 : 1))
}

/** @description Reads one `streamMinutesViewedAdaptiveGroups` node's filter and selection. */
const parseNode = (
	state: CloudflareState,
	vars: Record<string, unknown>,
	filter: string,
	selection: string,
): NodeQuery => {
	const variable = (field: string): string | undefined => {
		const name = new RegExp(`${field}:\\s*\\$(?<name>\\w+)`, 'u').exec(filter)?.groups?.name
		if (name === undefined || name === '') {
			return undefined
		}
		const value = vars[name]
		return typeof value === 'string' ? value : undefined
	}
	const uid = variable('uid')
	const from = Date.parse(variable('datetime_geq') ?? '')
	const to = Date.parse(variable('datetime_lt') ?? '')
	if (Number.isNaN(from) || Number.isNaN(to)) {
		throw new GraphqlError('the fake needs datetime_geq and datetime_lt filters', 'bad_request')
	}
	const now = Date.now()
	if (Math.min(to, now) - from > ANALYTICS_MAX_RANGE_MS) {
		throw new GraphqlError(
			`account "${state.accountId}" cannot request a time range wider than 4w4d`,
			'quota',
		)
	}
	if (now - from > ANALYTICS_RETENTION_MS) {
		throw new GraphqlError(
			`account "${state.accountId}" cannot request data older than 13w1d`,
			'quota',
		)
	}
	const dimension = DIMENSIONS.find((d) =>
		new RegExp(`dimensions\\s*\\{\\s*${d}\\b`, 'u').test(selection),
	)
	return { dimension, from, to, uid }
}

const NODES =
	/(?<alias>\w+)\s*:\s*streamMinutesViewedAdaptiveGroups\(filter:\s*\{(?<filter>[^}]*)\}[^)]*\)\s*\{(?<selection>[^]*?)\}\s*\}/gu

/**
 * @description Answers the Stream queries of a GraphQL request: every `alias:
 * streamMinutesViewedAdaptiveGroups(…)` node, filtered by `uid` and `datetime_geq`/`datetime_lt`
 * variables and grouped by its dimension (`date`, `datetimeHour` or `clientCountryName`). Errors
 * are shaped like Cloudflare's (HTTP 200).
 */
const answerGraphql = (
	state: CloudflareState,
	body: Record<string, unknown>,
): Record<string, unknown> => {
	const vars = isRecord(body.variables) ? body.variables : {}
	if (state.denyAnalytics || vars.accountTag !== state.accountId) {
		return graphqlError('not authorized for that account', 'authz')
	}
	const account: Record<string, Group[]> = {}
	const query = typeof body.query === 'string' ? body.query : ''
	try {
		for (const match of query.matchAll(NODES)) {
			const { alias = '', filter = '', selection = '' } = match.groups ?? {}
			account[alias] = groupRows(state, parseNode(state, vars, filter, selection))
		}
	} catch (error) {
		if (error instanceof GraphqlError) {
			return graphqlError(error.message, error.code)
		}
		throw error
	}
	return { data: { viewer: { accounts: [account] } }, errors: null }
}

const graphql: CloudflareHandler = async ({ method, req, res, state, url }) => {
	if (url.pathname !== '/client/v4/graphql' || method !== 'POST') {
		return false
	}
	if (req.headers.authorization !== `Bearer ${state.apiToken}`) {
		// Cloudflare answers a token it doesn't know with its REST-style envelope.
		sendJson(res, 400, failure(9106, 'Authentication failed (status: 400)'))
		return true
	}
	const body = await readJsonObject(req)
	sendJson(res, 200, answerGraphql(state, body))
	return true
}

export const GRAPHQL_ROUTES: readonly CloudflareHandler[] = [graphql]
