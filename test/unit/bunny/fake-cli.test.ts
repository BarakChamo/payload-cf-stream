import { expect, test } from 'vitest'

import { parseFakeArgs } from '../../../src/bin/args.js'
import { bannerValue, startFake, stopFake } from '../fakeProcess.js'

/** @description Whether the banner has printed both the library ID and the API key. */
const printedCredentials = (out: string): boolean =>
	/libraryId:\s+\S+/u.test(out) && /apiKey:\s+\S+/u.test(out)

test('parses --provider bunny', () => {
	expect(parseFakeArgs(['--provider', 'bunny']).provider).toBe('bunny')
	expect(parseFakeArgs([], { VIDEO_PROVIDER: 'bunny' }).provider).toBe('bunny')
})

test('payload-video-streaming-fake --provider bunny serves the Stream API and shuts down on SIGTERM', async () => {
	const { child, output } = await startFake('bunny', printedCredentials)
	try {
		const apiBaseUrl = bannerValue(output, 'apiBaseUrl')
		expect(bannerValue(output, 'cdnHostname')).toBe(`${apiBaseUrl}/cdn`)
		const res = await fetch(`${apiBaseUrl}/library/${bannerValue(output, 'libraryId')}/videos`, {
			headers: { AccessKey: bannerValue(output, 'apiKey') },
		})
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toMatchObject({ items: [], totalItems: 0 })
	} finally {
		await expect(stopFake(child)).resolves.toBe(0)
	}
}, 30_000)
