import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'

const createDoc = async (ctx: TestContext) => {
  const video = ctx.fake.addVideo()
  const doc = await ctx.payload.create({
    collection: SLUG,
    context: { cfStreamSkipSync: true },
    data: { readyToStream: true, status: 'ready', streamUID: video.uid, title: 'v' },
    overrideAccess: true,
  })
  return { doc, video }
}

describe('select', () => {
  let ctx: TestContext
  beforeAll(async () => {
    ctx = await setupTestPayload()
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  it('still populates playback when the caller selects only a few fields (admin list view)', async () => {
    const { doc } = await createDoc(ctx)
    const res = await ctx.payload.find({
      collection: SLUG,
      overrideAccess: true,
      select: { title: true },
      where: { id: { equals: doc.id } },
    })
    const found = res.docs[0] as Record<string, any>
    expect(found.title).toBe('v')
    expect(found.playback?.urls?.thumbnail).toContain('/thumbnails/thumbnail.jpg')
  })

  it('leaves exclusion selects alone', async () => {
    const { doc } = await createDoc(ctx)
    const found = (await ctx.payload.findByID({
      id: doc.id,
      collection: SLUG,
      overrideAccess: true,
      select: { cloudflare: false },
    })) as Record<string, any>
    expect(found.cloudflare).toBeUndefined()
    expect(found.title).toBe('v')
  })
})
