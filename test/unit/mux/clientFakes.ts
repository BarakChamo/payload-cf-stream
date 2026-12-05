import { vi } from 'vitest'

import type { MuxClientOptions } from '../../../src/providers/mux/client.js'
import { MuxClient } from '../../../src/providers/mux/client.js'
/** @description A scripted `fetch` for the MuxClient suites: each call takes the next response. */
import { typed } from '../../helpers/typed.js'

export interface Call {
	body?: BodyInit | null
	headers: Record<string, string>
	method: string
	url: string
}

export type Scripted = Error | Response | ((call: Call) => Response)

/** @description The URL a `fetch` input addresses. */
export const urlOf = (input: RequestInfo | URL): string => {
	if (typeof input === 'string') {
		return input
	}
	return input instanceof URL ? input.href : input.url
}

/** @description A call's JSON body, failing the test when it has none. */
export const jsonBody = (call: Call | undefined): unknown => {
	if (typeof call?.body !== 'string') {
		throw new TypeError('expected a call with a JSON body')
	}
	const body: unknown = JSON.parse(call.body)
	return body
}

export const data = (value: unknown, init: ResponseInit = {}) =>
	Response.json(
		{ data: value },
		{
			headers: { 'content-type': 'application/json' },
			status: 200,
			...init,
		},
	)

export const fail = (status: number, type: string, ...messages: string[]) =>
	Response.json({ error: { messages, type } }, { status })

/** @description A MuxClient (with `options` over the defaults) whose fetch plays `responses`. */
export const setupWith = (options: Partial<MuxClientOptions>, ...responses: Scripted[]) => {
	const calls: Call[] = []
	const fetchMock = vi.fn<typeof fetch>(async (input, init = {}) => {
		const call: Call = {
			body: init.body,
			headers: typed<Record<string, string>>(init.headers ?? {}),
			method: init.method ?? 'GET',
			url: urlOf(input),
		}
		calls.push(call)
		const next = responses.shift()
		if (!next) {
			throw new Error(`Unexpected fetch ${call.method} ${call.url}`)
		}
		if (next instanceof Error) {
			throw next
		}
		return typeof next === 'function' ? next(call) : next
	})
	const client = new MuxClient({
		fetch: fetchMock,
		retryBaseDelayMs: 1,
		tokenId: 'id',
		tokenSecret: 'secret',
		...options,
	})
	return { calls, client, fetchMock }
}

/** @description A MuxClient whose fetch plays `responses`. */
export const setup = (...responses: Scripted[]) => setupWith({}, ...responses)

export const BASIC = `Basic ${Buffer.from('id:secret').toString('base64')}`
