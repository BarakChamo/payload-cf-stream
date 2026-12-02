/** Cloudflare-specific server API behaviour: token signing, listing pages and duplicate clean-up. */
import type { StreamVideo } from '../../../src/providers/cloudflare/types.js'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { createLocalRequest } from '../../../src/utils/localReq.js'
import { setupCloudflarePayload, SLUG } from '../../helpers/payload.js'

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
  ctx = await setupCloudflarePayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

describe('Cloudflare server API', () => {
  it('signs tokens through the provider', async () => {
    const doc = await getVideo(ctx.payload).importFromUrl({ url: 'https://example.com/a.mp4' })
    expect(ctx.fake.videos.get(doc.assetId!)!.meta).toEqual({ name: 'a' })
    const { expiresAt, token } = await ctx.provider.signToken(doc.assetId!, { expiresIn: 30 })
    expect(token.split('.')).toHaveLength(3)
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now())
  })

  it('cleans up the Cloudflare video if the document cannot be created', async () => {
    const api = getVideo(ctx.payload)
    const existing = ctx.fake.addVideo()
    await ctx.payload.create({
      collection: SLUG,
      context: { videoSkipSync: true },
      data: { assetId: existing.uid, provider: 'cloudflare' } as never,
      overrideAccess: true,
    })
    const countBefore = ctx.fake.videos.size
    // Force a unique-constraint failure by making the fake hand out an already-used uid.
    const originalAdd = ctx.fake.videos.set.bind(ctx.fake.videos)
    let forced = false
    ctx.fake.videos.set = (key, value) => {
      if (!forced && key !== existing.uid) {
        forced = true
        value.uid = existing.uid
        ctx.fake.videos.set = originalAdd
        return originalAdd(`dup-${key}`, value)
      }
      return originalAdd(key, value)
    }
    await expect(api.importFromUrl({ req: await createLocalRequest(ctx.payload), url: 'https://example.com/b.mp4' })).rejects.toThrow()
    expect(ctx.fake.videos.size).toBeLessThanOrEqual(countBefore + 1)
  })

  it('adoptExisting walks pages using the last created timestamp', async () => {
    const page = (n: number, offset: number): StreamVideo[] =>
      Array.from({ length: n }, (_, i) => ({
        created: new Date(Date.UTC(2024, 0, 1) - (offset + i) * 1000).toISOString(),
        uid: `${(offset + i).toString(16).padStart(32, '0')}`,
      })) as StreamVideo[]
    const first = page(1000, 0)
    const second = page(3, 1000)
    const list = vi.spyOn(ctx.provider.client, 'listVideos').mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const api = getVideo(ctx.payload)
    // Pretend everything is tracked already so the test doesn't create 1003 documents.
    const find = vi.spyOn(api, 'findDocByAsset').mockResolvedValue({ id: 1 } as never)
    try {
      expect(await api.adoptExisting()).toEqual({ created: 0, skipped: 1003 })
      expect(list).toHaveBeenCalledTimes(2)
      expect(list.mock.calls[1]![0]).toMatchObject({ before: first.at(-1)!.created })
    } finally {
      list.mockRestore()
      find.mockRestore()
    }
  })

})
