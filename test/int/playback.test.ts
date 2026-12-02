import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CAPABILITIES, createVideoDoc, setupTestPayload, SLUG, type TestContext } from '../helpers/payload.js'

describe('playback', () => {
  let ctx: TestContext
  let denyPlaybackFor: null | string = null

  beforeAll(async () => {
    ctx = await setupTestPayload({
      pluginOptions: {
        access: { playback: ({ req }) => (req.user as null | { role?: string })?.role !== denyPlaybackFor },
        playback: { expiresIn: 120 },
      },
      // Sign locally, so reads (the virtual `playback` field) can include signed URLs too.
      providerOptions: (fake) => fake.localSigningOptions(),
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  // Signing every video of the library (Bunny) is covered by the provider's own suite.
  it.skipIf(CAPABILITIES.signedPlayback === 'library')('returns public URLs for unsigned videos (anonymous read allowed by collection access)', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = (await res.json()) as Record<string, any>
    expect(body).toMatchObject({ assetId, provider: ctx.providerId, readyToStream: true, signed: false, signedPlayback: false, status: 'ready' })
    expect((await fetch(body.urls.hls)).status).toBe(200)
    expect((await fetch(body.urls.thumbnail)).status).toBe(200)
  })

  it('signs URLs for signed videos, and they work against the provider', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=60`, { as: 'viewer' })
    const body = (await res.json()) as Record<string, any>
    expect(body).toMatchObject({ signed: true, signedPlayback: true })
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now())
    expect(new Date(body.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 61_000)
    expect((await fetch(body.urls.hls)).status).toBe(200)
    expect((await fetch(body.urls.iframe)).status).toBe(200)
    expect((await fetch(body.urls.thumbnail)).status).toBe(200)
  })

  it('populates a virtual `playback` field on reads, including through relationships', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    const post = await ctx.payload.create({ collection: 'posts', data: { title: 'p', video: doc.id as number }, overrideAccess: true })

    const res = await ctx.api('GET', `/posts/${post.id}?depth=1`)
    const body = (await res.json()) as Record<string, any>
    expect(body.video.playback).toMatchObject({ provider: ctx.providerId, signed: true })
    expect((await fetch(body.video.playback.urls.hls)).status).toBe(200)

    const local = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect((local as Record<string, any>).playback.signed).toBe(true)
  })

  it('withholds signed URLs from readers denied by access.playback', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    denyPlaybackFor = 'viewer'
    try {
      expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })).status).toBe(403)
      const read = (await (await ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' })).json()) as Record<string, any>
      expect(read.playback).toMatchObject({ signed: false, urls: null })
      expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'editor' })).status).toBe(200)
    } finally {
      denyPlaybackFor = null
    }
  })

  it('validates requests', async () => {
    const { doc } = await createVideoDoc(ctx)
    expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=-5`)).status).toBe(400)
    const empty = await ctx.payload.create({ collection: SLUG, data: { title: 'none' } as never, overrideAccess: true })
    expect((await ctx.api('GET', `/${SLUG}/${empty.id}/playback`)).status).toBe(409)
  })

  it('hides videos from users without collection read access (404, not 403)', async () => {
    const { doc } = await createVideoDoc(ctx)
    const read = ctx.payload.collections[SLUG]!.config.access
    const original = read.read
    read.read = ({ req }) => Boolean(req.user)
    try {
      expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).status).toBe(404)
    } finally {
      read.read = original
    }
  })
})
