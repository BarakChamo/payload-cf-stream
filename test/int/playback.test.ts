import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { StreamClient } from '../../src/cloudflare/client.js'
import { decodeStreamToken } from '../../src/cloudflare/signing.js'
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

describe('playback with a self-signing key', () => {
  let ctx: TestContext
  let denyPlaybackFor: null | string = null

  beforeAll(async () => {
    ctx = await setupTestPayload({
      pluginOptions: {
        access: {
          playback: ({ req }) => (req.user as { role?: string } | null)?.role !== denyPlaybackFor,
        },
        playback: { accessRules: [{ action: 'allow', country: ['US'], type: 'ip.geoip.country' }], expiresIn: 120 },
      },
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  const withKey = async () => {
    const client = new StreamClient({ accountId: ctx.fake.accountId, apiBaseUrl: ctx.fake.apiBaseUrl, apiToken: ctx.fake.apiToken })
    const key = await client.createSigningKey()
    const service = (await import('../../src/service.js')).getCFStream(ctx.payload)
    ;(service.options as { signingKey?: unknown }).signingKey = { keyId: key.id, pem: key.pem }
    return key
  }

  it('returns public URLs for unsigned videos (anonymous read allowed by collection access)', async () => {
    const { doc, video } = await createDoc(ctx)
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = (await res.json()) as Record<string, any>
    expect(body).toMatchObject({ readyToStream: true, requiresSignedURLs: false, signed: false, uid: video.uid })
    expect(body.urls.hls).toBe(`${ctx.fake.deliveryBaseUrl}/${video.uid}/manifest/video.m3u8`)
    expect((await fetch(body.urls.hls)).status).toBe(200)
  })

  it('self-signs tokens for signed videos and they work against the delivery server', async () => {
    const key = await withKey()
    const { doc, video } = await createDoc(ctx, { requireSignedURLs: true })
    // Unsigned access is blocked
    expect((await fetch(`${ctx.fake.deliveryBaseUrl}/${video.uid}/manifest/video.m3u8`)).status).toBe(401)

    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=60`, { as: 'viewer' })
    const body = (await res.json()) as Record<string, any>
    expect(body).toMatchObject({ requiresSignedURLs: true, signed: true })
    const { header, payload } = decodeStreamToken(body.token)
    expect(header.kid).toBe(key.id)
    expect(payload.sub).toBe(video.uid)
    expect(payload.accessRules).toEqual([{ action: 'allow', country: ['US'], type: 'ip.geoip.country' }])
    expect((payload.exp as number) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(60)
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now())
    expect(body.urls.hls).toContain(`/${body.token}/manifest/video.m3u8`)
    expect((await fetch(body.urls.hls)).status).toBe(200)
    expect((await fetch(body.urls.iframe)).status).toBe(200)
    expect((await fetch(body.urls.thumbnail)).status).toBe(200)
  })

  it('populates a virtual `playback` field on reads, including through relationships', async () => {
    await withKey()
    const { doc } = await createDoc(ctx, { requireSignedURLs: true })
    const post = await ctx.payload.create({ collection: 'posts', data: { title: 'p', video: doc.id }, overrideAccess: true })

    const res = await ctx.api('GET', `/posts/${post.id}?depth=1`)
    const body = (await res.json()) as Record<string, any>
    expect(body.video.playback).toMatchObject({ signed: true })
    expect((await fetch(body.video.playback.urls.hls)).status).toBe(200)

    const local = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect((local as Record<string, any>).playback.signed).toBe(true)
  })

  it('withholds signed URLs from readers denied by access.playback', async () => {
    await withKey()
    const { doc } = await createDoc(ctx, { requireSignedURLs: true })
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
    const { doc } = await createDoc(ctx)
    expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=-5`)).status).toBe(400)
    const empty = await ctx.payload.create({ collection: SLUG, data: { title: 'none' }, overrideAccess: true })
    expect((await ctx.api('GET', `/${SLUG}/${empty.id}/playback`)).status).toBe(409)
  })
})

