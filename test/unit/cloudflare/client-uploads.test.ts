import { describe, expect, it } from 'vitest'

import {
	BASIC_UPLOAD_MAX_BYTES,
	UPLOAD_MAX_DURATION_SECONDS,
} from '../../../src/providers/cloudflare/client.js'
import { decodeTusMetadata } from '../../../src/providers/cloudflare/tus.js'
import { defined } from '../../helpers/defined.js'
import type { Call } from './clientHarness.js'
import {
	BASE,
	callAt,
	fail,
	blobBody,
	jsonBody,
	largeBlob,
	networkError,
	ok,
	setup,
	streamError,
	uploadedFile,
} from './clientHarness.js'

/** @description A 502 that a retry may recover from. */
const badGateway = () => new Response('oops', { status: 502 })

describe('StreamClient', () => {
	it('uploads small files through a direct upload created with every setting, with no update afterwards', async () => {
		const uploadURL = 'https://upload.videodelivery.net/f'
		const { calls, client } = setup(
			ok({ uid: 'f', uploadURL }),
			new Response(null, { status: 200 }),
			ok({ meta: { name: 'a.mp4' }, requireSignedURLs: true, uid: 'f' }),
		)
		const video = await client.uploadFile(new Uint8Array([1, 2, 3]), {
			allowedOrigins: ['example.com'],
			creator: 'c',
			expiry: '2030-01-01T00:00:00Z',
			filename: 'a.mp4',
			maxDurationSeconds: 120,
			meta: { team: 'x' },
			requireSignedURLs: true,
			scheduledDeletion: '2030-02-01T00:00:00Z',
			thumbnailTimestampPct: 0.5,
			watermark: { uid: 'wm' },
		})
		expect(video).toMatchObject({ requireSignedURLs: true, uid: 'f' })
		expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`POST ${BASE}/direct_upload`,
			`POST ${uploadURL}`,
			`GET ${BASE}/f`,
		])
		expect(jsonBody(callAt(calls, 0))).toStrictEqual({
			allowedOrigins: ['example.com'],
			creator: 'c',
			expiry: '2030-01-01T00:00:00Z',
			maxDurationSeconds: 120,
			meta: { name: 'a.mp4', team: 'x' },
			requireSignedURLs: true,
			scheduledDeletion: '2030-02-01T00:00:00Z',
			thumbnailTimestampPct: 0.5,
			watermark: { uid: 'wm' },
		})
		// The file goes to the one-time URL as multipart `file`, without the API token.
		expect(callAt(calls, 1).body).toBeInstanceOf(FormData)
		expect(uploadedFile(callAt(calls, 1)).name).toBe('a.mp4')
		expect(uploadedFile(callAt(calls, 1)).size).toBe(3)
		expect(callAt(calls, 1).headers).toStrictEqual({})
	})

	it('reserves the maximum duration and names the video when no settings are given', async () => {
		const { calls, client } = setup(
			ok({ uid: 'f', uploadURL: 'https://upload/f' }),
			new Response(null),
			ok({ uid: 'f' }),
		)
		await client.uploadFile(new Blob([new Uint8Array([1])]))
		expect(jsonBody(callAt(calls, 0))).toStrictEqual({
			maxDurationSeconds: UPLOAD_MAX_DURATION_SECONDS,
			meta: { name: 'upload' },
		})
		const named = setup(
			ok({ uid: 'g', uploadURL: 'https://upload/g' }),
			new Response(null),
			ok({ uid: 'g' }),
		)
		await named.client.uploadFile(new Uint8Array([1]), {
			filename: 'file.mp4',
			meta: { name: 'Title' },
		})
		expect(jsonBody(callAt(named.calls, 0))).toMatchObject({ meta: { name: 'Title' } })
		// Cloudflare renames the video after the uploaded file, so the part carries the video's name.
		expect(uploadedFile(callAt(named.calls, 1)).name).toBe('Title')
	})

	it('deletes the pending video when the file upload is rejected or fails', async () => {
		const rejected = setup(
			ok({ uid: 'f', uploadURL: 'https://upload/f' }),
			fail(413, [{ code: 10_005, message: 'Duration exceeds maxDurationSeconds' }]),
			ok(null),
		)
		const rejection = await streamError(rejected.client.uploadFile(new Uint8Array([1])))
		expect(rejection.status).toBe(413)
		expect(rejection.message).toContain('maxDurationSeconds')
		expect(rejected.calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`POST ${BASE}/direct_upload`,
			'POST https://upload/f',
			`DELETE ${BASE}/f`,
		])

		const broken = setup(ok({ uid: 'f', uploadURL: 'https://upload/f' }), networkError, ok(null))
		const err = await streamError(broken.client.uploadFile(new Uint8Array([1])))
		expect(err.status).toBe(0)
		expect(err.message).toContain('ECONNRESET')
		// Not retried; the pending video is removed.
		expect(broken.calls.map((c) => c.method)).toStrictEqual(['POST', 'POST', 'DELETE'])
	})

	it('retries 5xx for idempotent requests only (a POST may already have created the video)', async () => {
		const get = setup(badGateway, ok({ uid: 'v' }))
		await expect(get.client.getVideo('v')).resolves.toMatchObject({ uid: 'v' })
		expect(get.fetchMock).toHaveBeenCalledTimes(2)
		const post = setup(badGateway, ok({ uid: 'v' }))
		await expect(post.client.uploadFromUrl({ input: 'https://x/a.mp4' })).rejects.toThrow(/502/u)
		expect(post.fetchMock).toHaveBeenCalledTimes(1)
	})

	it('retries network failures for idempotent requests and reports them clearly', async () => {
		const { client, fetchMock } = setup(networkError, ok({ uid: 'v' }))
		await expect(client.getVideo('v')).resolves.toMatchObject({ uid: 'v' })
		expect(fetchMock).toHaveBeenCalledTimes(2)

		// POST is never retried (it could create a duplicate), and the error names the cause.
		const post = setup(networkError)
		const err = await streamError(post.client.uploadFromUrl({ input: 'https://example.com/a.mp4' }))
		expect(err.status).toBe(0)
		expect(err.message).toContain('ECONNRESET')
		expect(post.fetchMock).toHaveBeenCalledTimes(1)
	})

	it('surfaces tus chunk failures as CloudflareStreamError', async () => {
		const { client } = setup(fail(413, [{ code: 10_011, message: 'Chunk too large' }]))
		const file = new Blob([new Uint8Array(10)])
		const err = await streamError(client.tusPatchAll('https://tus/u', file))
		expect(err.status).toBe(413)
		expect(err.message).toContain('Chunk too large')
	})

	it('uploads large files via tus with Cloudflare-compatible chunks', async () => {
		const size = BASIC_UPLOAD_MAX_BYTES + 1
		const blob = largeBlob(size)
		const patchSizes: number[] = []
		let offset = 0
		const patch = (call: Call) => {
			const chunk = blobBody(call)
			expect(call.headers['Upload-Offset']).toBe(String(offset))
			patchSizes.push(chunk.size)
			offset += chunk.size
			return new Response(null, { headers: { 'upload-offset': String(offset) }, status: 204 })
		}
		const chunk = 100 * 1024 * 1024
		const patches = Array.from({ length: Math.ceil(size / chunk) }, () => patch)
		const { calls, client } = setup(
			new Response(null, {
				headers: { location: 'https://tus/u', 'stream-media-id': 'big' },
				status: 201,
			}),
			...patches,
			ok({ uid: 'big' }),
		)
		const video = await client.uploadFile(blob, { chunkSize: chunk, filename: 'big.mp4' })
		expect(video.uid).toBe('big')
		expect(patchSizes).toStrictEqual([chunk, chunk, size - 2 * chunk])
		expect(defined(calls.at(-1)).url).toBe(`${BASE}/big`)
		// Only a name: no update call.
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
	})

	it('sends large-file settings in tus metadata and sets custom meta before sending bytes', async () => {
		const size = BASIC_UPLOAD_MAX_BYTES + 1
		const blob = largeBlob(size)
		const { calls, client } = setup(
			new Response(null, {
				headers: { location: 'https://tus/u', 'stream-media-id': 'big' },
				status: 201,
			}),
			ok({ meta: { name: 'Big', team: 'x' }, uid: 'big' }),
			new Response(null, { headers: { 'upload-offset': String(size) }, status: 204 }),
			ok({ uid: 'big' }),
		)
		await client.uploadFile(blob, {
			chunkSize: 200 * 1024 * 1024,
			creator: 'c',
			expiry: '2030-01-01T00:00:00Z',
			filename: 'big.mp4',
			maxDurationSeconds: 60,
			meta: { name: 'Big', team: 'x' },
			requireSignedURLs: true,
			watermark: { uid: 'wm' },
		})
		expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`POST ${BASE}?direct_user=true`,
			`POST ${BASE}/big`,
			'PATCH https://tus/u',
			`GET ${BASE}/big`,
		])
		expect(callAt(calls, 0).headers['Upload-Creator']).toBe('c')
		expect(decodeTusMetadata(callAt(calls, 0).headers['Upload-Metadata'])).toStrictEqual({
			expiry: '2030-01-01T00:00:00Z',
			maxdurationseconds: '60',
			name: 'Big',
			requiresignedurls: true,
			watermark: 'wm',
		})
		expect(jsonBody(callAt(calls, 1))).toStrictEqual({ meta: { name: 'Big', team: 'x' } })
	})
})
