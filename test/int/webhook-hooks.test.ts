import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWebhookSignatureHeader } from '../../src/cloudflare/webhook.js'
import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
const SECRET = 'whsec-test'
let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload({ pluginOptions: { webhook: { secret: SECRET } } })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const createVideoDoc = async (state: 'pendingupload' | 'ready' = 'pendingupload') => {
  const video = ctx.fake.addVideo({ status: { state } })
  const doc = await ctx.payload.create({
    collection: SLUG,
    context: { cfStreamSkipSync: true },
    data: { status: state, streamUID: video.uid, title: 'Doc' },
    overrideAccess: true,
  })
  return { doc, video }
}

const postWebhook = (body: string, signature?: string) =>
  ctx.api('POST', `/${SLUG}/webhook`, {
    body,
    headers: { 'content-type': 'application/json', ...(signature ? { 'webhook-signature': signature } : {}) },
  })

describe('webhook endpoint', () => {
  it('applies a correctly signed notification (no Payload auth needed)', async () => {
    const { doc, video } = await createVideoDoc()
    ctx.fake.setState(video.uid, 'ready')
    const { body, signature } = ctx.fake.buildWebhook(video.uid, SECRET)
    const res = await postWebhook(body, signature)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ matched: true, ok: true })
    const updated = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect(updated).toMatchObject({ duration: 5, readyToStream: true, status: 'ready' })
  })

  it('maps error payloads using either documented field spelling', async () => {
    const { doc, video } = await createVideoDoc()
    const body = JSON.stringify({
      readyToStream: false,
      status: { errReasonCode: 'ERR_DURATION_EXCEED_CONSTRAINT', errReasonText: 'Too long', state: 'error' },
      uid: video.uid,
    })
    const res = await postWebhook(body, createWebhookSignatureHeader(SECRET, body))
    expect(res.status).toBe(200)
    const updated = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect(updated).toMatchObject({
      error: { code: 'ERR_DURATION_EXCEED_CONSTRAINT', message: 'Too long' },
      status: 'error',
    })
  })

  it('rejects missing, invalid and stale signatures', async () => {
    const { video } = await createVideoDoc()
    const { body } = ctx.fake.buildWebhook(video.uid, SECRET)
    expect((await postWebhook(body)).status).toBe(401)
    expect((await postWebhook(body, createWebhookSignatureHeader('wrong', body))).status).toBe(401)
    const stale = createWebhookSignatureHeader(SECRET, body, Math.floor(Date.now() / 1000) - 3600)
    expect((await postWebhook(body, stale)).status).toBe(401)
    expect((await postWebhook(`${body} `, createWebhookSignatureHeader(SECRET, body))).status).toBe(401)
  })

  it('acknowledges notifications for unknown videos', async () => {
    const body = JSON.stringify({ status: { state: 'ready' }, uid: 'not-tracked' })
    const res = await postWebhook(body, createWebhookSignatureHeader(SECRET, body))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ matched: false, ok: true })
  })

  it('rejects signed bodies that are not video payloads', async () => {
    for (const body of ['not json', JSON.stringify({ nope: true })]) {
      const res = await postWebhook(body, createWebhookSignatureHeader(SECRET, body))
      expect(res.status).toBe(400)
    }
  })
})

describe('afterChange: pushing edits to Cloudflare', () => {
  it('pushes requireSignedURLs, allowedOrigins, thumbnail position and title/meta', async () => {
    const { doc, video } = await createVideoDoc('ready')
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
      as: 'editor',
      body: {
        allowedOrigins: ['example.com', '*.example.com'],
        meta: { campaign: 'launch' },
        requireSignedURLs: true,
        thumbnailTimestampPct: 0.25,
        title: 'Renamed',
      },
    })
    expect(res.status).toBe(200)
    const cf = ctx.fake.videos.get(video.uid)!
    expect(cf.requireSignedURLs).toBe(true)
    expect(cf.allowedOrigins).toEqual(['example.com', '*.example.com'])
    expect(cf.thumbnailTimestampPct).toBe(0.25)
    expect(cf.meta).toEqual({ campaign: 'launch', name: 'Renamed' })
  })

  it('does not call Cloudflare when nothing syncable changed', async () => {
    const { doc, video } = await createVideoDoc('ready')
    const before = ctx.fake.requests.length
    await ctx.payload.update({ id: doc.id, collection: SLUG, data: { status: 'ready' }, overrideAccess: true })
    const calls = ctx.fake.requests.slice(before).filter((r) => r.path.includes(video.uid))
    expect(calls).toEqual([])
  })

  it('does not push back updates that came from Cloudflare (sync / webhook)', async () => {
    const { doc, video } = await createVideoDoc('ready')
    ctx.fake.videos.get(video.uid)!.requireSignedURLs = true
    const before = ctx.fake.requests.length
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    const writes = ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')
    expect(writes).toEqual([])
    const updated = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect(updated.requireSignedURLs).toBe(true)
  })

  it('fails the update when Cloudflare rejects the change', async () => {
    const { doc, video } = await createVideoDoc('ready')
    ctx.fake.videos.delete(video.uid)
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { requireSignedURLs: true } })
    expect(res.status).toBeGreaterThanOrEqual(400)
    const unchanged = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    expect(unchanged.requireSignedURLs).toBe(false)
  })
})

describe('afterDelete', () => {
  it('deletes the Cloudflare video with the document', async () => {
    const { doc, video } = await createVideoDoc('ready')
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
    expect(res.status).toBe(200)
    expect(ctx.fake.videos.has(video.uid)).toBe(false)
  })

  it('tolerates videos already removed from Cloudflare', async () => {
    const { doc, video } = await createVideoDoc('ready')
    ctx.fake.videos.delete(video.uid)
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
    expect(res.status).toBe(200)
  })

  it('respects collection delete access', async () => {
    const { doc, video } = await createVideoDoc('ready')
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'editor' })
    expect(res.status).toBe(403)
    expect(ctx.fake.videos.has(video.uid)).toBe(true)
  })
})
