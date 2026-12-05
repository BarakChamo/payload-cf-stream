import { describe, expect, it, vi } from 'vitest'

import { MuxClient, MuxError } from '../../../src/providers/mux/client.js'
import { defined } from '../../helpers/defined.js'
import { caught, instanceOf } from './_helpers.js'
import { BASIC, data, fail, jsonBody, setup, urlOf } from './clientFakes.js'

describe('MuxClient', () => {
	it('requires credentials', () => {
		expect(() => new MuxClient({ tokenId: '', tokenSecret: 'x' })).toThrow(/tokenId/u)
		expect(() => new MuxClient({ tokenId: 'x', tokenSecret: '' })).toThrow(/tokenSecret/u)
	})

	it('authenticates with HTTP Basic and unwraps { data }', async () => {
		const { calls, client } = setup(
			data({ id: 'up1', status: 'waiting', url: 'https://storage/up1' }, { status: 201 }),
		)
		const upload = await client.createUpload({
			cors_origin: 'https://cms.example.com',
			new_asset_settings: { playback_policies: ['public'] },
		})
		expect(upload).toStrictEqual({ id: 'up1', status: 'waiting', url: 'https://storage/up1' })
		expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.mux.com/video/v1/uploads' })
		expect(defined(calls[0]).headers).toMatchObject({
			Authorization: BASIC,
			'Content-Type': 'application/json',
		})
		expect(jsonBody(calls[0])).toStrictEqual({
			cors_origin: 'https://cms.example.com',
			new_asset_settings: { playback_policies: ['public'] },
		})
	})

	it('supports a custom base URL', async () => {
		const fetchMock = vi.fn<typeof fetch>(async () => data({ id: 'a', status: 'ready' }))
		const client = new MuxClient({
			apiBaseUrl: 'http://127.0.0.1:9/',
			fetch: fetchMock,
			tokenId: 'i',
			tokenSecret: 's',
		})
		await client.getAsset('a b')
		expect(urlOf(defined(fetchMock.mock.calls[0])[0])).toBe(
			'http://127.0.0.1:9/video/v1/assets/a%20b',
		)
	})

	it('maps every endpoint the provider uses', async () => {
		const { calls, client } = setup(
			data({ id: 'up' }),
			data({ id: 'up', status: 'cancelled' }),
			data({ id: 'a' }, { status: 201 }),
			data({ id: 'a' }),
			new Response(null, { status: 204 }),
			new Response(null, { status: 204 }),
			data({ id: 'p', policy: 'signed' }, { status: 201 }),
			new Response(null, { status: 204 }),
			data({ id: 't', type: 'text' }, { status: 201 }),
			new Response(null, { status: 204 }),
			data([{ id: 'g', type: 'text' }], { status: 201 }),
			data({ id: 'r', resolution: 'highest' }, { status: 201 }),
			new Response(null, { status: 204 }),
			data({ id: 'k', private_key: 'cGVt' }, { status: 201 }),
			new Response(null, { status: 204 }),
		)
		await client.getUpload('up')
		await client.cancelUpload('up')
		await client.createAsset({
			inputs: [{ url: 'https://x/y.mp4' }],
			playback_policies: ['public'],
		})
		await client.updateAsset('a', { meta: { title: 'T' }, thumbnail_time: 2 })
		await client.deleteThumbnailTime('a')
		await expect(client.deleteAsset('a')).resolves.toBe(true)
		await client.createPlaybackId('a', 'signed')
		await client.deletePlaybackId('a', 'p')
		await client.createTrack('a', {
			language_code: 'en',
			text_type: 'subtitles',
			type: 'text',
			url: 'https://cms/en.vtt',
		})
		await client.deleteTrack('a', 't')
		await expect(
			client.generateSubtitles('a', 'audio1', [{ language_code: 'en', name: 'English' }]),
		).resolves.toHaveLength(1)
		await client.createStaticRendition('a', 'highest')
		await client.deleteStaticRendition('a', 'r')
		const signingKey = await client.createSigningKey()
		expect(signingKey.private_key).toBe('cGVt')
		await client.deleteSigningKey('k')
		expect(
			calls.map((c) => `${c.method} ${c.url.replace('https://api.mux.com', '')}`),
		).toStrictEqual([
			'GET /video/v1/uploads/up',
			'PUT /video/v1/uploads/up/cancel',
			'POST /video/v1/assets',
			'PATCH /video/v1/assets/a',
			'DELETE /video/v1/assets/a/thumbnail-time',
			'DELETE /video/v1/assets/a',
			'POST /video/v1/assets/a/playback-ids',
			'DELETE /video/v1/assets/a/playback-ids/p',
			'POST /video/v1/assets/a/tracks',
			'DELETE /video/v1/assets/a/tracks/t',
			'POST /video/v1/assets/a/tracks/audio1/generate-subtitles',
			'POST /video/v1/assets/a/static-renditions',
			'DELETE /video/v1/assets/a/static-renditions/r',
			'POST /system/v1/signing-keys',
			'DELETE /system/v1/signing-keys/k',
		])
		expect(jsonBody(calls[10])).toStrictEqual({
			generated_subtitles: [{ language_code: 'en', name: 'English' }],
		})
		expect(jsonBody(calls[6])).toStrictEqual({ policy: 'signed' })
	})

	it('lists assets with the cursor and keeps next_cursor', async () => {
		const { calls, client } = setup(Response.json({ data: [{ id: 'a' }], next_cursor: 'c2' }))
		await expect(client.listAssets({ cursor: 'c1', limit: 100 })).resolves.toStrictEqual({
			data: [{ id: 'a' }],
			next_cursor: 'c2',
		})
		expect(defined(calls[0]).url).toBe('https://api.mux.com/video/v1/assets?cursor=c1&limit=100')
	})

	it('backs off on 429 (honouring Retry-After) and retries any method', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'] })
		try {
			const { calls, client } = setup(
				fail(429, 'rate_limited', 'Too many requests'),
				new Response('', { headers: { 'retry-after': '2' }, status: 429 }),
				data({ id: 'a' }, { status: 201 }),
			)
			const pending = client.createAsset({ inputs: [{ url: 'https://x/y.mp4' }] })
			await vi.advanceTimersByTimeAsync(1)
			expect(calls).toHaveLength(2)
			await vi.advanceTimersByTimeAsync(1999)
			expect(calls).toHaveLength(2)
			await vi.advanceTimersByTimeAsync(1)
			await expect(pending).resolves.toStrictEqual({ id: 'a' })
			expect(calls).toHaveLength(3)
		} finally {
			vi.useRealTimers()
		}
	})

	it('retries 5xx and network errors for idempotent requests only', async () => {
		const get = setup(
			new Response('oops', { status: 502 }),
			new TypeError('fetch failed'),
			data({ id: 'a', status: 'ready' }),
		)
		await expect(get.client.getAsset('a')).resolves.toStrictEqual({ id: 'a', status: 'ready' })
		expect(get.calls).toHaveLength(3)

		const post = setup(new TypeError('fetch failed'))
		await expect(post.client.createAsset({ inputs: [{ url: 'https://x' }] })).rejects.toMatchObject(
			{ provider: 'mux', status: 0 },
		)
		expect(post.calls).toHaveLength(1)

		const post500 = setup(new Response('oops', { status: 500 }))
		await expect(post500.client.createPlaybackId('a', 'public')).rejects.toMatchObject({
			status: 500,
		})
		expect(post500.calls).toHaveLength(1)
	})

	it('gives up after maxRetries', async () => {
		const { calls, client } = setup(
			...Array.from({ length: 4 }, () => fail(429, 'rate_limited', 'slow down')),
		)
		await expect(client.getAsset('a')).rejects.toThrow(/HTTP 429.*slow down/u)
		expect(calls).toHaveLength(4)
	})

	it('turns error responses into MuxError', async () => {
		const { client } = setup(
			fail(404, 'not_found', 'Asset not found'),
			fail(400, 'invalid_parameters', 'bad', 'worse'),
			new Response('<html>', { status: 400 }),
		)
		const notFound = await caught(async () => client.getAsset('x'))
		expect(notFound).toBeInstanceOf(MuxError)
		expect(notFound).toMatchObject({
			isNotFound: true,
			isProviderError: true,
			provider: 'mux',
			status: 404,
			type: 'not_found',
		})
		const invalid = instanceOf(await caught(async () => client.updateAsset('x', {})), MuxError)
		expect(invalid.message).toBe('Mux API error (HTTP 400): bad; worse')
		expect(invalid.details).toStrictEqual([
			{ messages: ['bad', 'worse'], type: 'invalid_parameters' },
		])
		const html = instanceOf(await caught(async () => client.updateAsset('x', {})), MuxError)
		expect(html.message).toContain('<html>')
	})

	it('resolves false when deleting a missing asset', async () => {
		const { client } = setup(fail(404, 'not_found', 'gone'))
		await expect(client.deleteAsset('a')).resolves.toBe(false)
	})
})
