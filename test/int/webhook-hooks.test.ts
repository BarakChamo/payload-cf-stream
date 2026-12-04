import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CAPABILITIES, createVideoDoc, getDoc, setupTestPayload, SLUG, type TestContext } from '../helpers/payload.js'

const SECRET = 'whsec-test'
let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const postWebhook = (body: string, headers: Record<string, string> = {}, provider = ctx.providerId) =>
  ctx.api('POST', `/${SLUG}/webhook/${provider}`, { body, headers: { 'content-type': 'application/json', ...headers } })

describe.skipIf(!CAPABILITIES.webhooks)('webhook endpoint', () => {
  it('applies a correctly signed notification (no Payload auth needed)', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { readyToStream: false, status: 'waiting' })
    ctx.fake.setStatus(assetId, 'ready')
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    const res = await postWebhook(body, headers)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ matched: true, ok: true })
    expect(await getDoc(ctx, doc.id)).toMatchObject({ readyToStream: true, status: 'ready' })
  })

  it('applies error notifications', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { readyToStream: false, status: 'processing' })
    ctx.fake.setStatus(assetId, 'error', { code: 'ERR_DURATION_EXCEED_CONSTRAINT', message: 'Too long' })
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    expect((await postWebhook(body, headers)).status).toBe(200)
    expect(await getDoc(ctx, doc.id)).toMatchObject({
      error: { code: 'ERR_DURATION_EXCEED_CONSTRAINT', message: 'Too long' },
      status: 'error',
    })
  })

  it('rejects missing and invalid signatures', async () => {
    const { assetId } = await createVideoDoc(ctx)
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    expect((await postWebhook(body)).status).toBe(401)
    expect((await postWebhook(body, ctx.fake.buildWebhook(assetId, 'wrong').headers)).status).toBe(401)
    expect((await postWebhook(`${body} `, headers)).status).toBe(401)
  })

  it('acknowledges notifications for untracked videos', async () => {
    const { assetId } = ctx.fake.addAsset()
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    const res = await postWebhook(body, headers)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ matched: false, ok: true })
  })

  it('routes by provider: unknown providers are 404', async () => {
    const { assetId } = await createVideoDoc(ctx)
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    expect((await postWebhook(body, headers, 'not-a-provider')).status).toBe(404)
    // The old, provider-less path is gone.
    expect((await ctx.api('POST', `/${SLUG}/webhook`, { body, headers })).status).toBe(404)
  })
})

describe('beforeChange: pushing edits to the provider', () => {
  it('pushes signed playback, allowed origins, poster time and title', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const data: Record<string, unknown> = { meta: { campaign: 'launch' }, title: 'Renamed' }
    if (CAPABILITIES.signedPlayback === 'video') {
      data.signedPlayback = true
    }
    if (CAPABILITIES.allowedOrigins) {
      data.allowedOrigins = ['example.com', '*.example.com']
    }
    if (CAPABILITIES.thumbnailTime) {
      data.thumbnailTime = 1.25
    }
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: data })
    expect(res.status).toBe(200)
    const asset = await ctx.provider.getAsset({ assetId })
    expect(asset!.title).toBe('Renamed')
    if (CAPABILITIES.signedPlayback === 'video') {
      expect(asset!.signedPlayback).toBe(true)
    }
    if (CAPABILITIES.allowedOrigins) {
      expect(asset!.allowedOrigins).toEqual(['example.com', '*.example.com'])
    }
    if (CAPABILITIES.thumbnailTime) {
      expect(asset!.thumbnailTime).toBeCloseTo(1.25, 2)
    }
  })

  it('clears the poster time at the provider when the field is emptied, so a sync does not bring it back', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { duration: 5 })
    expect((await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { thumbnailTime: 1.25 } })).status).toBe(200)
    if (CAPABILITIES.thumbnailTime) {
      expect((await ctx.provider.getAsset({ assetId }))!.thumbnailTime).toBeCloseTo(1.25, 2)
    }
    expect((await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { thumbnailTime: null } })).status).toBe(200)
    const asset = await ctx.provider.getAsset({ assetId })
    // Back to the provider's default frame: none set (Mux), the first frame (Cloudflare); Bunny has no poster time.
    expect(asset!.thumbnailTime ?? 0).toBe(0)
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect((await getDoc(ctx, doc.id)).thumbnailTime ?? 0).toBe(0)
  })

  it('does not call the provider when nothing syncable changed', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const before = ctx.fake.requests.length
    await ctx.payload.update({ id: doc.id, collection: SLUG, data: { status: 'ready' } as never, overrideAccess: true })
    expect(ctx.fake.requests.slice(before).filter((r) => r.path.includes(assetId))).toEqual([])
  })

  it('does not push back updates that came from the provider (sync)', async () => {
    const { doc } = await createVideoDoc(ctx)
    const before = ctx.fake.requests.length
    await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')).toEqual([])
  })

  it('fails the update when the provider rejects the change', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.removeAsset(assetId)
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { title: 'Will fail' } })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await getDoc(ctx, doc.id)).title).toBe('v')
  })
})

describe('afterDelete', () => {
  it('deletes the asset with the document', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
    expect(res.status).toBe(200)
    expect(ctx.fake.hasAsset(assetId)).toBe(false)
  })

  it('tolerates assets already removed at the provider', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.removeAsset(assetId)
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })
    expect(res.status).toBe(200)
  })

  it('respects collection delete access', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const res = await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'editor' })
    expect(res.status).toBe(403)
    expect(ctx.fake.hasAsset(assetId)).toBe(true)
  })
})
