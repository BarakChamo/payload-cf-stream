import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createVideoDoc, setupTestPayload, SLUG, type TestContext } from '../helpers/payload.js'

describe('select', () => {
  let ctx: TestContext
  beforeAll(async () => {
    ctx = await setupTestPayload()
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  it('still populates playback when the caller selects only a few fields (admin list view)', async () => {
    const { doc } = await createVideoDoc(ctx)
    const res = await ctx.payload.find({
      collection: SLUG,
      overrideAccess: true,
      select: { title: true },
      where: { id: { equals: doc.id } },
    })
    const found = res.docs[0] as Record<string, any>
    expect(found.title).toBe('v')
    expect(found.playback?.urls?.thumbnail).toBeTruthy()
    expect(found.playback?.provider).toBe(ctx.providerId)
  })

  it('leaves exclusion selects alone', async () => {
    const { doc } = await createVideoDoc(ctx)
    const found = (await ctx.payload.findByID({
      id: doc.id,
      collection: SLUG,
      overrideAccess: true,
      select: { providerData: false },
    })) as Record<string, any>
    expect(found.providerData).toBeUndefined()
    expect(found.title).toBe('v')
  })
})
