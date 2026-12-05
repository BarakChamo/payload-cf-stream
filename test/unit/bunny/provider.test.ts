import { Upload } from 'tus-js-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { DirectUpload } from '../../../src/core/provider.js'
import { bunnyStream } from '../../../src/providers/bunny/provider.js'
import type { BunnyStreamProvider } from '../../../src/providers/bunny/provider.js'
import type { FakeBunnyStream } from '../../../src/testing/bunny.js'
/**
 * @description The provider against the in-process fake, without Payload: tus signing and captions.
 * Playback signing is in provider-playback.test.ts.
 */
import { defined } from '../../helpers/defined.js'
import { resetFakeBunny, startFakeBunny } from './_helpers.js'

const upload = async (
	endpoint: string,
	headers: Record<string, string>,
	metadata: Record<string, string>,
	data = Buffer.from('fake video bytes'),
) =>
	new Promise<void>((resolve, reject) => {
		new Upload(data, {
			endpoint,
			headers,
			metadata: { filetype: 'video/mp4', ...metadata },
			onError: reject,
			onSuccess: () => {
				resolve()
			},
			retryDelays: [],
		}).start()
	})

let fake: FakeBunnyStream
let provider: BunnyStreamProvider

beforeAll(async () => {
	fake = await startFakeBunny()
})

beforeEach(() => {
	provider = resetFakeBunny(fake)
})

afterAll(async () => {
	await fake.stop()
})

/** @description The parts of a tus direct upload a client needs; fails the test if any is missing. */
const tusTarget = (direct: DirectUpload) => {
	if (direct.protocol !== 'tus') {
		throw new Error(`expected tus, got ${direct.protocol}`)
	}
	return {
		assetId: defined(direct.ref.assetId, 'ref.assetId'),
		endpoint: defined(direct.endpoint, 'endpoint'),
		headers: defined(direct.headers, 'headers'),
		metadata: defined(direct.metadata, 'metadata'),
	}
}

/** @description Requests a transcription through the provider's (optional) `captions.generate`. */
const generate = async (ref: { assetId: string }, language: string) => {
	const { captions } = provider
	if (!captions.generate) {
		throw new Error('the Bunny provider should generate captions')
	}
	return captions.generate(ref, language)
}

describe('tus uploads', () => {
	it('creates the video and signs headers the tus endpoint accepts', async () => {
		const direct = await provider.createDirectUpload({
			creator: 'u1',
			meta: { campaign: 'x' },
			signedPlayback: false,
			size: 16,
			thumbnailTime: 1.5,
			title: 'Clip',
		})
		expect(direct).toMatchObject({
			endpoint: `${fake.url}/tusupload`,
			metadata: { thumbnailTime: '1500', title: 'Clip' },
			protocol: 'tus',
		})
		const target = tusTarget(direct)
		const guid = target.assetId
		expect(target.headers).toMatchObject({ LibraryId: fake.libraryId, VideoId: guid })
		expect(Number(target.headers.AuthorizationExpire)).toBeGreaterThanOrEqual(
			Math.floor(Date.now() / 1000) + 3600,
		)
		expect(JSON.stringify(direct)).not.toContain(fake.apiKey)
		expect(defined(fake.videos.get(guid)).metaTags).toStrictEqual([
			{ property: 'campaign', value: 'x' },
			{ property: 'creator', value: 'u1' },
		])

		await upload(target.endpoint, target.headers, target.metadata)
		const asset = defined(await provider.getAsset({ assetId: guid }))
		expect(asset.status).not.toBe('waiting')
	})

	it('rejects tampered, expired and incomplete signatures', async () => {
		const direct = await provider.createDirectUpload({
			signedPlayback: false,
			size: 16,
			title: 'Clip',
		})
		const { endpoint, headers, metadata } = tusTarget(direct)
		await expect(
			upload(endpoint, { ...headers, AuthorizationSignature: '0'.repeat(64) }, metadata),
		).rejects.toThrow(/401/u)
		await expect(
			upload(endpoint, { ...headers, AuthorizationExpire: '1000' }, metadata),
		).rejects.toThrow(/400/u)
		await expect(upload(endpoint, { ...headers, VideoId: 'other' }, metadata)).rejects.toThrow(
			/401/u,
		)
		const { AuthorizationSignature: _s, ...unsigned } = headers
		await expect(upload(endpoint, unsigned, metadata)).rejects.toThrow(/401/u)
		// A signature made with a different API key.
		const other = bunnyStream({ ...fake.providerOptions, apiKey: 'wrong-key' })
		await expect(
			other.createDirectUpload({ signedPlayback: false, size: 1, title: 'x' }),
		).rejects.toThrow(/401/u)
	})
})

describe('captions', () => {
	it('lists a requested transcription as processing until Bunny reports the track', async () => {
		const { assetId } = fake.addAsset()
		const track = await generate({ assetId }, 'de')
		expect(track).toStrictEqual({
			generated: true,
			label: 'de (auto-generated)',
			language: 'de-auto',
			status: 'processing',
		})
		await expect(provider.captions.list({ assetId })).resolves.toStrictEqual([track])
		await expect
			.poll(
				async () => {
					const tracks = await provider.captions.list({ assetId })
					return tracks[0]?.status
				},
				{ timeout: 2000 },
			)
			.toBe('ready')
		await provider.captions.remove({ assetId }, 'de-auto')
		await expect(provider.captions.list({ assetId })).resolves.toStrictEqual([])
		await expect(generate({ assetId }, 'english')).rejects.toMatchObject({
			status: 400,
		})
	})
})
