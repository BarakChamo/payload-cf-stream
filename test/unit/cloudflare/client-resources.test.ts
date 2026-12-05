import { describe, expect, it } from 'vitest'

import { hasCustomMeta } from '../../../src/providers/cloudflare/client.js'
import { BASE, callAt, fail, jsonBody, ok, setup } from './clientHarness.js'

describe('StreamClient', () => {
	it('tells custom meta apart from a name', () => {
		expect(hasCustomMeta(undefined)).toBe(false)
		expect(hasCustomMeta({ name: 'a' })).toBe(false)
		expect(hasCustomMeta({ name: 'a', team: 'x' })).toBe(true)
	})

	it('manages signing keys and tokens', async () => {
		const { calls, client } = setup(
			ok({ id: 'k', jwk: 'j', pem: 'p' }),
			ok([{ id: 'k' }]),
			ok(null),
			ok({ token: 't' }),
		)
		await expect(client.createSigningKey()).resolves.toMatchObject({ id: 'k' })
		await expect(client.listSigningKeys()).resolves.toHaveLength(1)
		await client.deleteSigningKey('k')
		await expect(client.createToken('v', { exp: 1 })).resolves.toBe('t')
		expect(calls.map((c) => `${c.method} ${c.url}`)).toStrictEqual([
			`POST ${BASE}/keys`,
			`GET ${BASE}/keys`,
			`DELETE ${BASE}/keys/k`,
			`POST ${BASE}/v/token`,
		])
	})

	it('manages captions', async () => {
		const { calls, client } = setup(
			ok([]),
			ok({ language: 'en' }),
			ok({ generated: true, language: 'fr' }),
			new Response('WEBVTT\n', { status: 200 }),
			ok(''),
		)
		await client.listCaptions('v')
		await client.uploadCaption('v', 'en', 'WEBVTT\n')
		await client.generateCaption('v', 'fr')
		await expect(client.getCaptionVtt('v', 'en')).resolves.toBe('WEBVTT\n')
		await client.deleteCaption('v', 'en')
		expect(callAt(calls, 1).method).toBe('PUT')
		expect(callAt(calls, 1).body).toBeInstanceOf(FormData)
		expect(calls.map((c) => c.url.replace(BASE, ''))).toStrictEqual([
			'/v/captions',
			'/v/captions/en',
			'/v/captions/fr/generate',
			'/v/captions/en/vtt',
			'/v/captions/en',
		])
	})

	it('manages audio tracks', async () => {
		const track = { default: false, label: 'Dub', status: 'queued', uid: 'a1' }
		const { calls, client } = setup(
			ok({ audio: [track] }),
			ok(track),
			ok({ ...track, default: true }),
			ok('ok'),
			ok({}),
		)
		await expect(client.listAudioTracks('v')).resolves.toStrictEqual([track])
		await client.copyAudioTrack('v', { label: 'Dub', url: 'https://x/a.m4a' })
		await client.updateAudioTrack('v', 'a1', { default: true })
		await client.deleteAudioTrack('v', 'a1')
		// A video without tracks may answer without the `audio` key.
		await expect(client.listAudioTracks('v')).resolves.toStrictEqual([])
		expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toStrictEqual([
			'GET /v/audio',
			'POST /v/audio/copy',
			'PATCH /v/audio/a1',
			'DELETE /v/audio/a1',
			'GET /v/audio',
		])
		expect(jsonBody(callAt(calls, 1))).toStrictEqual({
			label: 'Dub',
			url: 'https://x/a.m4a',
		})
		expect(jsonBody(callAt(calls, 2))).toStrictEqual({ default: true })
	})

	it('manages downloads', async () => {
		const { calls, client } = setup(
			ok({ default: { status: 'inprogress' } }),
			ok({}),
			ok({}),
			ok(null),
		)
		await client.createDownload('v')
		await client.createDownload('v', 'audio')
		await client.getDownloads('v')
		await client.deleteDownload('v', 'audio')
		expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toStrictEqual([
			'POST /v/downloads',
			'POST /v/downloads/audio',
			'GET /v/downloads',
			'DELETE /v/downloads/audio',
		])
	})

	it('manages webhooks (null when none configured)', async () => {
		const { client } = setup(
			ok({ notificationUrl: 'https://x', secret: 's' }),
			fail(404, [{ code: 10_003, message: 'Not Found' }]),
			ok(null),
			ok({ totalStorageMinutes: 0, totalStorageMinutesLimit: 1000, videoCount: 0 }),
		)
		await expect(client.setWebhook('https://x')).resolves.toMatchObject({ secret: 's' })
		await expect(client.getWebhook()).resolves.toBeNull()
		await client.deleteWebhook()
		await expect(client.storageUsage()).resolves.toMatchObject({ totalStorageMinutesLimit: 1000 })
	})
})
