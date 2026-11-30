import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'

const createDoc = async (ctx: TestContext, data: Record<string, unknown> = {}) => {
  const video = ctx.fake.addVideo({ requireSignedURLs: Boolean(data.requireSignedURLs) })
  const doc = await ctx.payload.create({
    collection: SLUG,
    context: { cfStreamSkipSync: true },
    data: { readyToStream: true, status: 'ready', streamUID: video.uid, title: 'v', ...data },
    overrideAccess: true,
  })
  return { doc, video }
}

describe('playback without a signing key (Cloudflare /token fallback)', () => {
  let ctx: TestContext
  beforeAll(async () => {
    ctx = await setupTestPayload({
      pluginOptions: {
        collection: {
          override: (c) => ({
            ...c,
            access: { create: () => true, delete: () => true, read: ({ req }) => Boolean(req.user), update: () => true },
          }),
        },
      },
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  it('mints tokens via the API on the playback endpoint, but never on plain reads', async () => {
    const { doc } = await createDoc(ctx, { requireSignedURLs: true })
    const before = ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length
    const read = (await (await ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' })).json()) as Record<string, any>
    expect(read.playback).toMatchObject({ signed: false, urls: null })
    expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length).toBe(before)

    const body = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })).json()) as Record<
      string,
      any
    >
    expect(body.signed).toBe(true)
    expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length).toBe(before + 1)
    expect((await fetch(body.urls.hls)).status).toBe(200)
  })

  it('hides videos from users without collection read access (404, not 403)', async () => {
    const { doc } = await createDoc(ctx)
    expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).status).toBe(404)
  })
})
