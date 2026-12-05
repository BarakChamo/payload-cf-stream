import { describe, expect, it, vi } from 'vitest'

import { MUX_CHUNK_MULTIPLE, MuxError } from '../../../src/providers/mux/client.js'
/** @description MuxClient direct uploads: single and chunked PUTs, retries and failures. */
import { defined } from '../../helpers/defined.js'
import { caught, instanceOf } from './_helpers.js'
import { setup, setupWith } from './clientFakes.js'

describe('MuxClient', () => {
	it('PUTs a small file in one request, without credentials', async () => {
		const { calls, client } = setup(new Response(null, { status: 200 }))
		await client.putFile('https://storage/up', new Blob(['abc']), MUX_CHUNK_MULTIPLE)
		expect(calls).toHaveLength(1)
		expect(calls[0]).toMatchObject({ method: 'PUT', url: 'https://storage/up' })
		expect(defined(calls[0]).headers).toStrictEqual({})
	})

	it('PUTs big files in Content-Range chunks, following the Range the server acknowledges', async () => {
		const size = MUX_CHUNK_MULTIPLE * 2 + 10
		const { calls, client } = setup(
			new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` }, status: 308 }),
			// The server only kept half of the second chunk: resend from there.
			new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE + 99}` }, status: 308 }),
			new Response(null, { status: 201 }),
		)
		await client.putFile('https://storage/up', new Blob([new Uint8Array(size)]), MUX_CHUNK_MULTIPLE)
		expect(calls.map((c) => c.headers['Content-Range'])).toStrictEqual([
			`bytes 0-${MUX_CHUNK_MULTIPLE - 1}/${size}`,
			`bytes ${MUX_CHUNK_MULTIPLE}-${MUX_CHUNK_MULTIPLE * 2 - 1}/${size}`,
			`bytes ${MUX_CHUNK_MULTIPLE + 100}-${size - 1}/${size}`,
		])
	})

	it('fails the upload on an error status', async () => {
		const { calls, client } = setup(new Response(null, { status: 400 }))
		await expect(client.putFile('https://storage/up', new Blob(['abc']))).rejects.toMatchObject({
			status: 400,
		})
		// Client errors are not retried.
		expect(calls).toHaveLength(1)
	})

	it('retries a failed chunk (network error, 5xx, 429) with the same Content-Range, backing off exponentially', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] })
		try {
			const size = MUX_CHUNK_MULTIPLE + 10
			const { calls, client } = setupWith(
				{ retryBaseDelayMs: 100 },
				new Response(null, {
					headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` },
					status: 308,
				}),
				new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
				new Response('busy', { status: 503 }),
				new Response(null, { status: 429 }),
				new Response(null, { status: 200 }),
			)
			const pending = client.putFile(
				'https://storage/up',
				new Blob([new Uint8Array(size)]),
				MUX_CHUNK_MULTIPLE,
			)
			await vi.advanceTimersByTimeAsync(0)
			expect(calls).toHaveLength(2)
			await vi.advanceTimersByTimeAsync(100)
			expect(calls).toHaveLength(3)
			await vi.advanceTimersByTimeAsync(199)
			expect(calls).toHaveLength(3)
			await vi.advanceTimersByTimeAsync(1)
			expect(calls).toHaveLength(4)
			await vi.advanceTimersByTimeAsync(400)
			await pending
			expect(calls).toHaveLength(5)
			const second = `bytes ${MUX_CHUNK_MULTIPLE}-${size - 1}/${size}`
			expect(calls.map((c) => c.headers['Content-Range'])).toStrictEqual([
				`bytes 0-${MUX_CHUNK_MULTIPLE - 1}/${size}`,
				second,
				second,
				second,
				second,
			])
			expect(calls.every((c) => c.headers.Authorization === undefined)).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})

	it('gives up on a chunk after maxRetries with a MuxError naming the bytes', async () => {
		const network = setup(
			...Array.from(
				{ length: 4 },
				() => new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }),
			),
		)
		const thrown = await caught(async () =>
			network.client.putFile('https://storage/up', new Blob(['abc'])),
		)
		expect(thrown).toBeInstanceOf(MuxError)
		const err = instanceOf(thrown, MuxError)
		expect(err).toMatchObject({ provider: 'mux', status: 0 })
		expect(err.message).toBe(
			'Mux upload failed: could not send the file (3 bytes) after 4 attempts (ECONNREFUSED)',
		)
		expect(network.calls).toHaveLength(4)

		const size = MUX_CHUNK_MULTIPLE * 2
		const server = setup(
			new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` }, status: 308 }),
			...Array.from({ length: 4 }, () => new Response(null, { status: 502 })),
		)
		const rejected = await caught(async () =>
			server.client.putFile(
				'https://storage/up',
				new Blob([new Uint8Array(size)]),
				MUX_CHUNK_MULTIPLE,
			),
		)
		expect(rejected).toBeInstanceOf(MuxError)
		const failed = instanceOf(rejected, MuxError)
		expect(failed.status).toBe(502)
		expect(failed.message).toBe(
			`Mux upload failed (HTTP 502) sending bytes ${MUX_CHUNK_MULTIPLE}-${size - 1} of ${size} after 4 attempts`,
		)
		expect(server.calls).toHaveLength(5)
	})
})
