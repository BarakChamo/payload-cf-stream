import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../../src/index.js'
/**
 * @description Cloudflare-specific server API behaviour: token signing, listing pages and duplicate
 * clean-up.
 */
import type { StreamVideo } from '../../../src/providers/cloudflare/types.js'
import type { FakeCloudflareStream } from '../../../src/testing/cloudflare.js'
import { createLocalRequest } from '../../../src/utils/localReq.js'
import { defined } from '../../helpers/defined.js'
import { setupCloudflarePayload, SLUG } from '../../helpers/payload.js'
import { cleanup } from '../_helpers.js'

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
	ctx = await setupCloudflarePayload()
})

afterAll(async () => {
	await cleanup(ctx)
})

/**
 * @description Forces a unique-constraint failure: the fake's next new video gets an already-used
 * uid (once; the original `set` is restored right after).
 */
const forceDuplicateUid = (fake: FakeCloudflareStream, usedUid: string) => {
	const originalAdd = fake.videos.set.bind(fake.videos)
	let forced = false
	fake.videos.set = (key, value) => {
		if (!forced && key !== usedUid) {
			forced = true
			value.uid = usedUid
			fake.videos.set = originalAdd
			return originalAdd(`dup-${key}`, value)
		}
		return originalAdd(key, value)
	}
}

/** @description A page of `n` listed videos, newest first, starting `offset` seconds back. */
const page = (n: number, offset: number): StreamVideo[] =>
	Array.from({ length: n }, (_, i) => ({
		created: new Date(Date.UTC(2024, 0, 1) - (offset + i) * 1000).toISOString(),
		uid: (offset + i).toString(16).padStart(32, '0'),
	})) as StreamVideo[]

describe('Cloudflare server API', () => {
	it('signs tokens through the provider', async () => {
		const doc = await getVideo(ctx.payload).importFromUrl({ url: 'https://example.com/a.mp4' })
		const assetId = defined(doc.assetId, 'the asset id')
		expect(defined(ctx.fake.videos.get(assetId), 'the fake video').meta).toStrictEqual({
			name: 'a',
		})
		const { expiresAt, token } = await ctx.provider.signToken(assetId, { expiresIn: 30 })
		expect(token.split('.')).toHaveLength(3)
		expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now())
	})

	it('cleans up the Cloudflare video if the document cannot be created', async () => {
		const api = getVideo(ctx.payload)
		const existing = ctx.fake.addVideo()
		await ctx.payload.create({
			collection: SLUG,
			context: { videoSkipSync: true },
			data: { assetId: existing.uid, provider: 'cloudflare' },
			overrideAccess: true,
		})
		const countBefore = ctx.fake.videos.size
		forceDuplicateUid(ctx.fake, existing.uid)
		await expect(
			api.importFromUrl({
				req: await createLocalRequest(ctx.payload),
				url: 'https://example.com/b.mp4',
			}),
		).rejects.toThrow(/assetKey/u)
		expect(ctx.fake.videos.size).toBeLessThanOrEqual(countBefore + 1)
	})

	it('adoptExisting walks pages using the last created timestamp', async () => {
		const first = page(1000, 0)
		const second = page(3, 1000)
		const list = vi
			.spyOn(ctx.provider.client, 'listVideos')
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce(second)
		const api = getVideo(ctx.payload)
		// Pretend everything is tracked already so the test doesn't create 1003 documents.
		const find = vi.spyOn(api, 'findDocByAsset').mockResolvedValue({ id: 1 })
		try {
			await expect(api.adoptExisting()).resolves.toStrictEqual({ created: 0, skipped: 1003 })
			expect(list).toHaveBeenCalledTimes(2)
			expect(defined(list.mock.calls[1], 'the second listVideos call')[0]).toMatchObject({
				before: defined(first.at(-1), 'the last video of the first page').created,
			})
		} finally {
			list.mockRestore()
			find.mockRestore()
		}
	})
})
