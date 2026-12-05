import { describe, expect, it, vi } from 'vitest'

import { BunnyStreamClient, BunnyStreamError } from '../../../src/providers/bunny/client.js'
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'

interface Call {
	body?: BodyInit | null
	headers: Record<string, string>
	method: string
	url: string
}

const ok = (body: unknown, init: ResponseInit = {}) =>
	Response.json(body, {
		headers: { 'content-type': 'application/json' },
		status: 200,
		...init,
	})
const status = (code: number, message: string, headers: Record<string, string> = {}) =>
	Response.json(
		{ message, statusCode: code, success: code < 400 },
		{
			headers,
			status: code,
		},
	)

const setup = (...responses: (Error | Response)[]) => {
	const calls: Call[] = []
	const fetchMock = vi.fn<typeof fetch>(async (input, init = {}) => {
		calls.push({
			body: init.body,
			headers: typed<Record<string, string>>(init.headers ?? {}),
			method: init.method ?? 'GET',
			url: input instanceof Request ? input.url : input.toString(),
		})
		const next = responses.shift()
		if (!next) {
			throw new Error('Unexpected fetch')
		}
		if (next instanceof Error) {
			throw next
		}
		return next
	})
	const client = new BunnyStreamClient({
		apiKey: 'lib-key',
		fetch: fetchMock,
		libraryId: 42,
		retryBaseDelayMs: 1,
	})
	return { calls, client }
}

const BASE = 'https://video.bunnycdn.com/library/42/videos'

/** @description The JSON body of the recorded call `call`. */
const jsonBody = (call: Call | undefined): Record<string, unknown> => {
	const body = defined(call, 'call').body
	if (typeof body !== 'string') {
		throw new TypeError(`expected a JSON string body, got ${typeof body}`)
	}
	return typed<Record<string, unknown>>(JSON.parse(body))
}

/** @description `value`, which must be a BunnyStreamError. */
const bunnyError = (value: unknown): BunnyStreamError => {
	if (!(value instanceof BunnyStreamError)) {
		throw new TypeError(`expected a BunnyStreamError, got ${String(value)}`)
	}
	return value
}

describe('BunnyStreamClient', () => {
	it('requires a library and key', () => {
		expect(() => new BunnyStreamClient({ apiKey: 'x', libraryId: '' })).toThrow(/libraryId/u)
		expect(() => new BunnyStreamClient({ apiKey: '', libraryId: 1 })).toThrow(/apiKey/u)
	})

	it('creates, reads, lists, updates and deletes videos with the AccessKey header', async () => {
		const { calls, client } = setup(
			ok({ guid: 'g1', title: 'T' }),
			ok({ guid: 'g1' }),
			ok({ currentPage: 2, items: [], itemsPerPage: 1000, totalItems: 0 }),
			status(200, 'OK'),
			status(200, 'OK'),
		)
		await expect(client.createVideo({ thumbnailTime: 1500, title: 'T' })).resolves.toMatchObject({
			guid: 'g1',
		})
		await client.getVideo('g1')
		await client.listVideos({ itemsPerPage: 1000, orderBy: 'date', page: 2 })
		await client.updateVideo('g1', { metaTags: [{ property: 'a', value: 'b' }], title: 'New' })
		await client.deleteVideo('g1')
		expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`POST ${BASE}`,
			`GET ${BASE}/g1`,
			`GET ${BASE}?itemsPerPage=1000&orderBy=date&page=2`,
			`POST ${BASE}/g1`,
			`DELETE ${BASE}/g1`,
		])
		expect(defined(calls[0]).headers.AccessKey).toBe('lib-key')
		expect(jsonBody(calls[0])).toStrictEqual({ thumbnailTime: 1500, title: 'T' })
		expect(jsonBody(calls[3])).toStrictEqual({
			metaTags: [{ property: 'a', value: 'b' }],
			title: 'New',
		})
	})

	it('uploads raw bytes with PUT and imports with /fetch', async () => {
		const { calls, client } = setup(
			status(200, 'OK'),
			ok({ id: 'g2', message: 'OK', success: true }),
			status(200, 'OK'),
		)
		await client.uploadVideo('g1', new Uint8Array([1, 2, 3]))
		expect(calls[0]).toMatchObject({ method: 'PUT', url: `${BASE}/g1` })
		expect(defined(calls[0]).headers['content-type']).toBe('application/octet-stream')
		await expect(
			client.fetchVideo({ title: 'x', url: 'https://e.com/a.mp4' }, { thumbnailTime: 2000 }),
		).resolves.toMatchObject({ guid: 'g2' })
		expect(defined(calls[1]).url).toBe(`${BASE}/fetch?thumbnailTime=2000`)
		// The documented response has no id.
		const fetched = await client.fetchVideo({ url: 'https://e.com/b.mp4' })
		expect(fetched.guid).toBeUndefined()
	})

	it('sends captions base64-encoded and starts transcription', async () => {
		const { calls, client } = setup(
			status(200, 'OK'),
			status(200, 'OK'),
			status(200, 'OK'),
			status(404, 'Caption not found'),
		)
		await client.addCaption('g1', 'en', 'WEBVTT\n', 'English')
		expect(defined(calls[0]).url).toBe(`${BASE}/g1/captions/en`)
		expect(jsonBody(calls[0])).toStrictEqual({
			captionsFile: Buffer.from('WEBVTT\n').toString('base64'),
			label: 'English',
			srclang: 'en',
		})
		await client.addCaption('g1', 'fr', new Blob(['WEBVTT fr']))
		expect(jsonBody(calls[1]).captionsFile).toBe(Buffer.from('WEBVTT fr').toString('base64'))
		await client.transcribe('g1', { targetLanguages: ['de'] })
		expect(defined(calls[2]).url).toBe(`${BASE}/g1/transcribe`)
		expect(jsonBody(calls[2])).toStrictEqual({ targetLanguages: ['de'] })
		await expect(client.deleteCaption('g1', 'xx')).resolves.toBeUndefined()
	})

	it('retries 429 (honouring Retry-After) and 5xx with backoff', async () => {
		const { calls, client } = setup(
			status(429, 'slow down', { 'retry-after': '0.001' }),
			status(503, 'busy'),
			ok({ guid: 'g1' }),
		)
		await expect(client.getVideo('g1')).resolves.toStrictEqual({ guid: 'g1' })
		expect(calls).toHaveLength(3)
	})

	it('gives up after maxRetries and surfaces the status', async () => {
		const { client } = setup(status(500, 'a'), status(500, 'b'), status(500, 'c'), status(500, 'd'))
		const err = await client.getVideo('g1').catch((error: unknown) => error)
		expect(err).toBeInstanceOf(BunnyStreamError)
		expect(err).toMatchObject({ provider: 'bunny', status: 500 })
	})

	it('retries network failures only for idempotent requests', async () => {
		const down = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
		const { calls, client } = setup(down, ok({ guid: 'g1' }))
		await client.getVideo('g1')
		expect(calls).toHaveLength(2)
		const post = setup(down)
		await expect(post.client.createVideo({ title: 'x' })).rejects.toMatchObject({
			message: /ECONNREFUSED/u,
			status: 0,
		})
		expect(post.calls).toHaveLength(1)
	})

	it('maps API errors, including 200 responses with success: false', async () => {
		const { client } = setup(
			status(404, 'Video not found'),
			ok({ message: 'Nope', statusCode: 400, success: false }),
			status(404, 'gone'),
		)
		const notFound = bunnyError(await client.getVideo('x').catch((error: unknown) => error))
		expect(notFound.isNotFound).toBe(true)
		expect(notFound.message).toMatch(/HTTP 404.*Video not found/u)
		await expect(client.updateVideo('x', { title: 't' })).rejects.toMatchObject({
			message: /Nope/u,
			status: 400,
		})
		// Deleting something already gone is fine.
		await expect(client.deleteVideo('x')).resolves.toBeUndefined()
	})
})
