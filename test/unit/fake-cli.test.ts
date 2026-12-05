import { expect, test } from 'vitest'

import { json } from './_helpers.js'
import { bannerValue, startFake, stopFake } from './fakeProcess.js'

test('payload-video-streaming-fake starts the Cloudflare fake, serves its API and shuts down on SIGTERM', async () => {
	const { child, output } = await startFake('cloudflare', (out) => /apiBaseUrl:\s+\S+/u.test(out))
	try {
		const apiBaseUrl = bannerValue(output, 'apiBaseUrl')
		const res = await fetch(`${apiBaseUrl}/accounts/fake-account/stream`, {
			headers: { authorization: 'Bearer fake-token' },
		})
		expect(res.status).toBe(200)
		const body = await json<{ success: boolean }>(res)
		expect(body.success).toBe(true)
	} finally {
		await expect(stopFake(child)).resolves.toBe(0)
	}
}, 30_000)

test('payload-video-streaming-fake --provider mux starts the Mux fake', async () => {
	const { child, output } = await startFake('mux', (out) => out.includes('tokenSecret:'))
	try {
		const apiBaseUrl = bannerValue(output, 'apiBaseUrl')
		expect(JSON.parse(bannerValue(output, 'delivery'))).toStrictEqual({
			image: `${apiBaseUrl}/image`,
			player: `${apiBaseUrl}/player`,
			stream: `${apiBaseUrl}/stream`,
		})
		const res = await fetch(`${apiBaseUrl}/video/v1/assets`, {
			headers: {
				authorization: `Basic ${Buffer.from('fake-token-id:fake-token-secret').toString('base64')}`,
			},
		})
		expect(res.status).toBe(200)
		const body = await json<{ data: unknown[] }>(res)
		expect(body.data).toStrictEqual([])
	} finally {
		await expect(stopFake(child)).resolves.toBe(0)
	}
}, 30_000)
