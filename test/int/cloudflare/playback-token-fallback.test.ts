import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createVideoDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'

describe('Cloudflare playback without a signing key (/token API fallback)', () => {
  let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
  beforeAll(async () => {
    ctx = await setupCloudflarePayload({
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
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    const before = ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length
    const read = (await (await ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' })).json()) as Record<string, any>
    expect(read.playback).toMatchObject({ signed: false, urls: null })
    expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length).toBe(before)

    const body = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })).json()) as Record<string, any>
    expect(body.signed).toBe(true)
    expect(ctx.fake.requests.filter((r) => r.path.endsWith('/token')).length).toBe(before + 1)
    expect((await fetch(body.urls.hls)).status).toBe(200)
  })

  it('hides videos from users without collection read access (404, not 403)', async () => {
    const { doc } = await createVideoDoc(ctx)
    expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).status).toBe(404)
  })
})
