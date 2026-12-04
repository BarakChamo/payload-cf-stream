/** Cloudflare webhook specifics and what edits look like at the Stream API. */
import { getVideo } from '../../../src/index.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createWebhookSignatureHeader } from '../../../src/providers/cloudflare/webhook.js'
import { createVideoDoc, getDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'

const SECRET = 'whsec-test'
let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
  ctx = await setupCloudflarePayload({ providerOptions: { webhook: { secret: SECRET } } })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const postWebhook = (body: string, signature?: string) =>
  ctx.api('POST', `/${SLUG}/webhook/cloudflare`, {
    body,
    headers: { 'content-type': 'application/json', ...(signature ? { 'webhook-signature': signature } : {}) },
  })

describe('Cloudflare webhooks', () => {
  it('maps error payloads using either documented field spelling', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { status: 'waiting' })
    const body = JSON.stringify({
      readyToStream: false,
      status: { errReasonCode: 'ERR_DURATION_EXCEED_CONSTRAINT', errReasonText: 'Too long', state: 'error' },
      uid: assetId,
    })
    expect((await postWebhook(body, createWebhookSignatureHeader(SECRET, body))).status).toBe(200)
    expect(await getDoc(ctx, doc.id)).toMatchObject({
      error: { code: 'ERR_DURATION_EXCEED_CONSTRAINT', message: 'Too long' },
      status: 'error',
    })
  })

  it('applies the full Cloudflare payload (duration, dimensions)', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { status: 'waiting' })
    ctx.fake.setState(assetId, 'ready')
    const { body, signature } = ctx.fake.buildWebhook(assetId, SECRET)
    expect(await (await postWebhook(body, signature)).json()).toEqual({ matched: true, ok: true })
    expect(await getDoc(ctx, doc.id)).toMatchObject({ duration: 5, height: 720, readyToStream: true, status: 'ready', width: 1280 })
  })

  it('rejects stale signatures', async () => {
    const { assetId } = await createVideoDoc(ctx)
    const { body } = ctx.fake.buildWebhook(assetId, SECRET)
    const stale = createWebhookSignatureHeader(SECRET, body, Math.floor(Date.now() / 1000) - 3600)
    expect((await postWebhook(body, stale)).status).toBe(401)
  })

  it('acknowledges unknown uids and rejects signed bodies that are not video payloads', async () => {
    const unknown = JSON.stringify({ status: { state: 'ready' }, uid: 'not-tracked' })
    expect(await (await postWebhook(unknown, createWebhookSignatureHeader(SECRET, unknown))).json()).toEqual({ matched: false, ok: true })
    for (const body of ['not json', JSON.stringify({ nope: true })]) {
      const res = await postWebhook(body, createWebhookSignatureHeader(SECRET, body))
      expect(res.status).toBe(400)
    }
  })
})

describe('Cloudflare: pushing edits', () => {
  it('sends allowedOrigins, thumbnailTimestampPct and meta.name, but not signing (a provider setting)', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { duration: 5 })
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
      as: 'editor',
      body: {
        allowedOrigins: ['example.com', '*.example.com'],
        meta: { campaign: 'launch' },
        signedPlayback: true,
        thumbnailTime: 1.25,
        title: 'Renamed',
      },
    })
    expect(res.status).toBe(200)
    const cf = ctx.fake.videos.get(assetId)!
    expect(cf.requireSignedURLs).toBe(false)
    expect((await getDoc(ctx, doc.id)).signedPlayback).toBe(false)
    expect(cf.allowedOrigins).toEqual(['example.com', '*.example.com'])
    expect(cf.thumbnailTimestampPct).toBe(0.25)
    expect(cf.meta).toEqual({ campaign: 'launch', name: 'Renamed' })
  })

  it('reads the duration from Cloudflare when the document has none', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { thumbnailTime: 2.5 } })
    expect(ctx.fake.videos.get(assetId)!.thumbnailTimestampPct).toBe(0.5)
  })

  it('applies a poster time chosen before the duration was known once the video is ready', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { readyToStream: false, status: 'processing', thumbnailTime: 1 })
    ctx.fake.setState(assetId, 'inprogress')
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
    expect((await getDoc(ctx, doc.id)).thumbnailTime).toBe(1)
    ctx.fake.setState(assetId, 'ready')
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
    expect(ctx.fake.videos.get(assetId)!.thumbnailTimestampPct).toBe(0.2)
    expect((await getDoc(ctx, doc.id)).thumbnailTime).toBe(1)
  })

  it('does not push back updates that came from Cloudflare', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.videos.get(assetId)!.allowedOrigins = ['cdn.example.com']
    const before = ctx.fake.requests.length
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')).toEqual([])
    expect((await getDoc(ctx, doc.id)).allowedOrigins).toEqual(['cdn.example.com'])
  })

  it("brings a video's signing back in line with the provider setting when it syncs", async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.videos.get(assetId)!.requireSignedURLs = true // changed outside the plugin
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(ctx.fake.videos.get(assetId)!.requireSignedURLs).toBe(false)
    expect((await getDoc(ctx, doc.id)).signedPlayback).toBe(false)
  })

  it('applySigning() updates every video once the provider setting changes', async () => {
    const { assetId: a } = await createVideoDoc(ctx)
    const { assetId: b } = await createVideoDoc(ctx)
    const options = ctx.provider.options as { signedPlayback?: boolean }
    options.signedPlayback = true
    try {
      const result = await getVideo(ctx.payload).applySigning()
      expect(result.failed).toBe(0)
      expect(result.updated).toBeGreaterThanOrEqual(2)
      expect(ctx.fake.videos.get(a)!.requireSignedURLs).toBe(true)
      expect(ctx.fake.videos.get(b)!.requireSignedURLs).toBe(true)
      expect((await getVideo(ctx.payload).applySigning()).updated).toBe(0)
    } finally {
      options.signedPlayback = undefined
      await getVideo(ctx.payload).applySigning()
    }
  })

  it('fails the update when Cloudflare rejects the change', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.videos.delete(assetId)
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { title: 'Never saved' } })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await getDoc(ctx, doc.id)).title).not.toBe('Never saved')
  })
})
