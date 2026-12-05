import { expect, test } from 'vitest'

import { StreamClient } from '../../../src/providers/cloudflare/client.js'
import { startFakeCloudflareStream } from '../../../src/testing/cloudflare.js'
import { typed } from '../../helpers/typed.js'

test('hands out URLs on the configured public URL (e.g. behind portless)', async () => {
	const fake = await startFakeCloudflareStream({ publicUrl: 'http://fake.myapp.localhost/' })
	try {
		expect(fake.apiBaseUrl).toBe('http://fake.myapp.localhost/client/v4')
		expect(fake.deliveryBaseUrl).toBe('http://fake.myapp.localhost/delivery')
		expect(fake.providerOptions).toStrictEqual({
			accountId: 'fake-account',
			apiBaseUrl: 'http://fake.myapp.localhost/client/v4',
			apiToken: 'fake-token',
			deliveryBaseUrl: 'http://fake.myapp.localhost/delivery',
		})
		// The server itself still listens locally; talk to it directly.
		const local = typed<{ server: { address: () => { port: number } } }>(fake).server.address().port
		const client = new StreamClient({
			accountId: fake.accountId,
			apiBaseUrl: `http://127.0.0.1:${local}/client/v4`,
			apiToken: fake.apiToken,
		})
		const { uid, uploadURL } = await client.createDirectUpload({ maxDurationSeconds: 60 })
		expect(uploadURL).toBe(`http://fake.myapp.localhost/upload/${uid}`)
		const video = await client.getVideo(uid)
		expect(video.preview).toBe(`http://fake.myapp.localhost/delivery/${uid}/watch`)
	} finally {
		await fake.stop()
	}
})
