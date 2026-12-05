import { vi } from 'vitest'

import { CloudflareStreamError, StreamClient } from '../../../src/providers/cloudflare/client.js'
/**
 * @description A scripted fetch for the StreamClient unit tests: each call takes the next queued
 * response (or response function) and is recorded for the assertions.
 */
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'
import { requestUrl } from '../_fetch.js'

export interface Call {
	body?: BodyInit | null
	headers: Record<string, string>
	method: string
	url: string
}

export const BASE = 'https://api.cloudflare.com/client/v4/accounts/acc/stream'

/** @description A successful Cloudflare API envelope around `result`. */
export const ok = (result: unknown, init: ResponseInit = {}) =>
	Response.json(
		{ errors: [], messages: [], result, success: true },
		{
			headers: { 'content-type': 'application/json' },
			status: 200,
			...init,
		},
	)

/** @description A failed Cloudflare API envelope. */
export const fail = (status: number, errors: { code: number; message: string }[]) =>
	Response.json({ errors, messages: [], result: null, success: false }, { status })

/** @description A response function that fails the way a dropped connection does. */
export const networkError = (): Response => {
	throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
}

/** @description A client whose fetch answers with `responses`, in order. */
export const setup = (...responses: (Response | ((call: Call) => Response))[]) => {
	const calls: Call[] = []
	const fetchMock = vi.fn<typeof fetch>(async (input, init = {}) => {
		const call: Call = {
			body: init.body,
			headers: typed<Record<string, string>>(init.headers ?? {}),
			method: init.method ?? 'GET',
			url: requestUrl(input),
		}
		calls.push(call)
		const next = responses.shift()
		if (next === undefined) {
			throw new Error(`Unexpected fetch ${call.method} ${call.url}`)
		}
		return typeof next === 'function' ? next(call) : next
	})
	const client = new StreamClient({
		accountId: 'acc',
		apiToken: 'tok',
		fetch: fetchMock,
		retryBaseDelayMs: 1,
	})
	return { calls, client, fetchMock }
}

/** @description The recorded call at `index`, failing the test when there is none. */
export const callAt = (calls: Call[], index: number): Call => defined(calls[index], `call ${index}`)

/** @description The JSON body a call sent. */
export const jsonBody = (call: Call): unknown => {
	const body: unknown = JSON.parse(typed<string>(call.body))
	return body
}

/** @description The multipart `file` part a call sent. */
export const uploadedFile = (call: Call): File => {
	if (!(call.body instanceof FormData)) {
		throw new TypeError('expected a multipart body')
	}
	const file = call.body.get('file')
	if (!(file instanceof File)) {
		throw new TypeError('expected a `file` part')
	}
	return file
}

/** @description The Blob body a call sent (a tus chunk). */
export const blobBody = (call: Call): Blob => {
	if (!(call.body instanceof Blob)) {
		throw new TypeError('expected a Blob body')
	}
	return call.body
}

/** @description A Blob-like file of `size` bytes, too large to allocate, that slices on demand. */
export const largeBlob = (size: number): Blob => {
	const blob = typed<Blob>({
		size,
		slice: (a: number, b: number) => new Blob([new Uint8Array(b - a)]),
	})
	Object.setPrototypeOf(blob, Blob.prototype)
	return blob
}

/** @description The CloudflareStreamError a promise rejects with. */
export const streamError = async (promise: Promise<unknown>): Promise<CloudflareStreamError> => {
	const error = await promise.then(
		() => new Error('expected a rejection'),
		(error_: unknown) => error_,
	)
	if (!(error instanceof CloudflareStreamError)) {
		throw new TypeError(`expected a CloudflareStreamError, got ${String(error)}`)
	}
	return error
}
