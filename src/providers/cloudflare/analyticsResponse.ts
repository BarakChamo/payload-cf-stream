/** @description Parsing of Cloudflare GraphQL Analytics responses (provider JSON). */
import { isRecord } from '../guards.js'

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

const stringOrUndefined = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description A GraphQL (or REST envelope) error from provider JSON. */
const toGraphqlError = (value: unknown): GraphqlError => {
	const error = isRecord(value) ? value : {}
	const code = isRecord(error.extensions) ? stringOrUndefined(error.extensions.code) : undefined
	return {
		...(code === undefined ? {} : { extensions: { code } }),
		message: stringOrUndefined(error.message) ?? '',
	}
}

/** @description A `streamMinutesViewedAdaptiveGroups` row from provider JSON. */
const toGroup = (value: unknown): MinutesViewedGroup => {
	const group = isRecord(value) ? value : {}
	const dimensions = isRecord(group.dimensions) ? group.dimensions : {}
	const minutes = isRecord(group.sum) ? group.sum.minutesViewed : undefined
	return {
		dimensions: {
			clientCountryName: stringOrUndefined(dimensions.clientCountryName),
			date: stringOrUndefined(dimensions.date),
			datetimeHour: stringOrUndefined(dimensions.datetimeHour),
		},
		sum: { minutesViewed: typeof minutes === 'number' ? minutes : 0 },
	}
}

/** @description The first account node of an analytics response, with its row lists parsed. */
const toAccount = (data: unknown): Record<string, MinutesViewedGroup[]> | undefined => {
	const viewer = isRecord(data) ? data.viewer : undefined
	const accounts = isRecord(viewer) ? viewer.accounts : undefined
	const account: unknown = Array.isArray(accounts) ? accounts[0] : undefined
	if (!isRecord(account)) {
		return undefined
	}
	return Object.fromEntries(
		Object.entries(account).map(([alias, groups]) => [
			alias,
			Array.isArray(groups) ? groups.map((group) => toGroup(group)) : [],
		]),
	)
}

/**
 * @description The errors and account node of an analytics response body. Cloudflare's REST-style
 * envelope (e.g. a rejected token) has `errors` with `code` and `message` too; a body that isn't
 * JSON has neither.
 */
export const parseAnalyticsBody = (
	text: string,
): { account: Record<string, MinutesViewedGroup[]> | undefined; errors: GraphqlError[] } => {
	let body: unknown
	try {
		body = JSON.parse(text)
	} catch {
		return { account: undefined, errors: [] }
	}
	if (!isRecord(body)) {
		return { account: undefined, errors: [] }
	}
	const errors = Array.isArray(body.errors) ? body.errors.map((e) => toGraphqlError(e)) : []
	return { account: toAccount(body.data), errors }
}
