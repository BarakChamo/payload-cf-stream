import { describe, expect, it, vi } from 'vitest'

import { CloudflareStreamError, StreamClient } from '../../../src/providers/cloudflare/client.js'
import { decodeTusMetadata } from '../../../src/providers/cloudflare/tus.js'
import { BASE, callAt, fail, jsonBody, ok, setup, streamError } from './clientHarness.js'

describe('StreamClient', () => {
	it('requires credentials', () => {
		expect(() => new StreamClient({ accountId: '', apiToken: 'x' })).toThrow(/accountId/u)
		expect(() => new StreamClient({ accountId: 'x', apiToken: '' })).toThrow(/apiToken/u)
	})

	it('supports a custom base URL', () => {
		const client = new StreamClient({
			accountId: 'a b',
			apiBaseUrl: 'http://localhost:9999/v4/',
			apiToken: 't',
		})
		expect(client.streamUrl).toBe('http://localhost:9999/v4/accounts/a%20b/stream')
	})

	it('creates direct uploads with auth + JSON body', async () => {
		const { calls, client } = setup(
			ok({ uid: 'u1', uploadURL: 'https://upload.videodelivery.net/u1' }),
		)
		const result = await client.createDirectUpload({ maxDurationSeconds: 60, meta: { name: 'x' } })
		expect(result.uid).toBe('u1')
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${BASE}/direct_upload` })
		expect(callAt(calls, 0).headers.Authorization).toBe('Bearer tok')
		expect(callAt(calls, 0).headers['Content-Type']).toBe('application/json')
		expect(jsonBody(callAt(calls, 0))).toStrictEqual({
			maxDurationSeconds: 60,
			meta: { name: 'x' },
		})
	})

	it('creates tus uploads with metadata and reads Location / stream-media-id', async () => {
		const { calls, client } = setup(
			new Response(null, {
				headers: {
					location: 'https://upload.videodelivery.net/tus/u2?tusv2=true',
					'stream-media-id': 'u2',
				},
				status: 201,
			}),
		)
		const result = await client.createTusUpload({
			allowedOrigins: ['example.com', 'a.example.com'],
			creator: 'user-1',
			maxDurationSeconds: 600,
			name: 'clip.mp4',
			requireSignedURLs: true,
			uploadLength: 12_345,
		})
		expect(result).toStrictEqual({
			location: 'https://upload.videodelivery.net/tus/u2?tusv2=true',
			uid: 'u2',
		})
		expect(callAt(calls, 0).url).toBe(`${BASE}?direct_user=true`)
		expect(callAt(calls, 0).headers).toMatchObject({
			'Tus-Resumable': '1.0.0',
			'Upload-Creator': 'user-1',
			'Upload-Length': '12345',
		})
		expect(decodeTusMetadata(callAt(calls, 0).headers['Upload-Metadata'])).toStrictEqual({
			allowedorigins: 'example.com,a.example.com',
			maxdurationseconds: '600',
			name: 'clip.mp4',
			requiresignedurls: true,
		})
	})

	it('errors when tus headers are missing or the length is invalid', async () => {
		const { client } = setup(new Response(null, { status: 201 }))
		await expect(client.createTusUpload({ uploadLength: 10 })).rejects.toThrow(/Location/u)
		await expect(client.createTusUpload({ uploadLength: 0 })).rejects.toThrow(/uploadLength/u)
	})

	it('unwraps API errors into CloudflareStreamError', async () => {
		const { client } = setup(fail(403, [{ code: 10_002, message: 'Authorization Failure' }]))
		const err = await streamError(client.getVideo('x'))
		expect(err).toBeInstanceOf(CloudflareStreamError)
		expect(err).toMatchObject({ errors: [{ code: 10_002 }], status: 403 })
		expect(err.message).toMatch(/10002: Authorization Failure/u)
	})

	it('treats success:false with HTTP 200 as an error', async () => {
		const { client } = setup(fail(200, [{ code: 10_011, message: 'Storage capacity exceeded' }]))
		await expect(client.createDirectUpload({ maxDurationSeconds: 1 })).rejects.toThrow(/10011/u)
	})

	it('handles non-JSON error bodies', async () => {
		const { client } = setup(new Response('Bad gateway html', { status: 400 }))
		await expect(client.getVideo('x')).rejects.toThrow(/HTTP 400.*Bad gateway/u)
	})

	it('retries 429 (honouring retry-after) and 5xx', async () => {
		vi.useFakeTimers()
		try {
			const { client, fetchMock } = setup(
				new Response('', { headers: { 'retry-after': '1' }, status: 429 }),
				new Response('', { status: 502 }),
				ok({ uid: 'v' }),
			)
			const promise = client.getVideo('v')
			await vi.runAllTimersAsync()
			await expect(promise).resolves.toStrictEqual({ uid: 'v' })
			expect(fetchMock).toHaveBeenCalledTimes(3)
		} finally {
			vi.useRealTimers()
		}
	})

	it('gives up after maxRetries', async () => {
		const { client } = setup(...Array.from({ length: 4 }, () => new Response('', { status: 503 })))
		await expect(client.getVideo('v')).rejects.toMatchObject({ status: 503 })
	})

	it('deleteVideo returns false for missing videos and rethrows other errors', async () => {
		const { client } = setup(
			new Response(null, { status: 200 }),
			fail(404, [{ code: 10_003, message: 'Not Found' }]),
			fail(403, [{ code: 10_002, message: 'nope' }]),
		)
		await expect(client.deleteVideo('a')).resolves.toBe(true)
		await expect(client.deleteVideo('b')).resolves.toBe(false)
		await expect(client.deleteVideo('c')).rejects.toBeInstanceOf(CloudflareStreamError)
	})

	it('lists videos with query params, updates and gets', async () => {
		const { calls, client } = setup(ok([{ uid: 'a' }]), ok({ uid: 'a' }), ok({ uid: 'a' }))
		await client.listVideos({ creator: 'me', limit: 10, status: 'ready' })
		await client.updateVideo('a', { requireSignedURLs: true })
		await client.getVideo('a')
		expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`GET ${BASE}?creator=me&limit=10&status=ready`,
			`POST ${BASE}/a`,
			`GET ${BASE}/a`,
		])
	})

	it('copies from URL', async () => {
		const { calls, client } = setup(
			ok({ status: { state: 'downloading' }, uid: 'c' }),
			ok({ status: { state: 'downloading' }, uid: 'd' }),
		)
		await client.uploadFromUrl({ input: 'https://x/y.mp4', meta: { name: 'n' } })
		expect(callAt(calls, 0).url).toBe(`${BASE}/copy`)
		expect(jsonBody(callAt(calls, 0))).toStrictEqual({
			input: 'https://x/y.mp4',
			meta: { name: 'n' },
		})
		// The deprecated `url` is sent as `input`.
		// oxlint-disable-next-line typescript/no-deprecated -- this test covers the deprecated option itself
		await client.uploadFromUrl({ url: 'https://x/z.mp4' })
		expect(jsonBody(callAt(calls, 1))).toStrictEqual({ input: 'https://x/z.mp4' })
	})
})

describe('error details', () => {
	it('includes Cloudflare `messages` details in error text', async () => {
		const res = Response.json(
			{
				errors: [{ code: 10_005, message: 'Bad Request' }],
				messages: [{ code: 10_005, message: 'could not determine the size of the file' }],
				result: null,
				success: false,
			},
			{ status: 400 },
		)
		const client = new StreamClient({
			accountId: 'a',
			apiToken: 't',
			fetch: async () => res,
		})
		await expect(client.uploadFromUrl({ input: 'https://x' })).rejects.toThrow(
			/Bad Request; could not determine the size/u,
		)
	})
})
