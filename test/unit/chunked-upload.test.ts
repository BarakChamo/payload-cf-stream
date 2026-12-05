import { describe, expect, it, vi } from 'vitest'

import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'
import { requestUrl } from './_fetch.js'

interface Call {
	headers: Record<string, string>
	method: string
	size: number
	url: string
}

const server = (respond: (call: Call, index: number) => Response) => {
	const calls: Call[] = []
	const fetchMock = vi.fn<typeof fetch>(async (url, init = {}) => {
		if (init.signal?.aborted === true) {
			throw Object.assign(new Error('aborted'), { name: 'AbortError' })
		}
		const call = {
			headers: typed<Record<string, string>>(init.headers),
			method: init.method ?? 'GET',
			size: typed<Blob>(init.body).size,
			url: requestUrl(url),
		}
		calls.push(call)
		return respond(call, calls.length - 1)
	})
	return { calls, fetch: fetchMock }
}

/** @description Answers 308 (incomplete) to the first `incomplete` chunks, then 200. */
const completesAfter = (incomplete: number) => (_: Call, i: number) =>
	new Response(null, { status: i < incomplete ? 308 : 200 })

/** @description Acknowledges only `range` of the first chunk, then completes. */
const acknowledgesFirst = (range: string) => (_: Call, i: number) =>
	i === 0
		? new Response(null, { headers: { range }, status: 308 })
		: new Response(null, { status: 200 })

/** @description Pauses the held upload while its first chunk is in flight. */
const pausesOnFirst = (holder: { upload?: ChunkedUpload }) => (_: Call, i: number) => {
	if (i === 0) {
		defined(holder.upload, 'upload').pause()
	}
	return new Response(null, { status: 308 })
}

const file = new Blob([new Uint8Array(10)])

describe('ChunkedUpload (put-chunked)', () => {
	it('PUTs sequential Content-Range chunks and reports progress', async () => {
		const { calls, fetch } = server(completesAfter(3))
		const progress: number[] = []
		await new ChunkedUpload({
			chunkSize: 3,
			fetch,
			file,
			headers: { 'x-a': '1' },
			onProgress: (n) => {
				progress.push(n)
			},
			url: 'https://up/1',
		}).start()
		expect(calls.map((c) => [c.method, c.headers['Content-Range'], c.size])).toStrictEqual([
			['PUT', 'bytes 0-2/10', 3],
			['PUT', 'bytes 3-5/10', 3],
			['PUT', 'bytes 6-8/10', 3],
			['PUT', 'bytes 9-9/10', 1],
		])
		expect(defined(calls[0]).headers['x-a']).toBe('1')
		expect(progress).toStrictEqual([3, 6, 9, 10])
	})

	it('follows the Range the server acknowledges', async () => {
		const { calls, fetch } = server(acknowledgesFirst('bytes=0-1'))
		await new ChunkedUpload({ chunkSize: 5, fetch, file, url: 'https://up/2' }).start()
		expect(calls.map((c) => c.headers['Content-Range'])).toStrictEqual([
			'bytes 0-4/10',
			'bytes 2-6/10',
			'bytes 7-9/10',
		])
	})

	it('fails on server errors and resumes after a pause', async () => {
		const failing = server(() => new Response('no', { status: 500 }))
		await expect(
			new ChunkedUpload({ chunkSize: 4, fetch: failing.fetch, file, url: 'https://up/3' }).start(),
		).rejects.toThrow(/HTTP 500/u)

		const holder: { upload?: ChunkedUpload } = {}
		const pausing = server(pausesOnFirst(holder))
		const upload = new ChunkedUpload({
			chunkSize: 4,
			fetch: pausing.fetch,
			file,
			url: 'https://up/4',
		})
		holder.upload = upload
		await expect(upload.start()).rejects.toMatchObject({ name: 'AbortError' })
		expect(upload.offset).toBe(4)
		await upload.start()
		expect(pausing.calls.map((c) => c.headers['Content-Range'])).toStrictEqual([
			'bytes 0-3/10',
			'bytes 4-7/10',
			'bytes 8-9/10',
		])
	})

	it('validates the chunk size', () => {
		expect(() => new ChunkedUpload({ chunkSize: 0, file, url: 'x' })).toThrow(/chunkSize/u)
	})
})
