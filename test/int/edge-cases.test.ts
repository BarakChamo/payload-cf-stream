/**
 * Failure paths and less common branches: provider clean-up on delete, rollback when the document
 * write fails, validation, disabled webhooks and size limits.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo, VideoService } from '../../src/index.js'
import { resolveOptions } from '../../src/options.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { CAPABILITIES, getDoc, offlineProvider, pendingId, setupTestPayload, SLUG, type TestContext } from '../helpers/payload.js'

let ctx: TestContext

// No webhook secret on purpose.
beforeAll(async () => {
  ctx = await setupTestPayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

const service = () => getVideo(ctx.payload)
const localReq = () => createLocalRequest(ctx.payload)
const readyUpload = async () => {
  const upload = await service().createUpload({ filename: 'a.mp4', size: 10 })
  const { assetId } = ctx.fake.simulateUpload(upload.upload.ref)
  ctx.fake.setStatus(assetId, 'ready')
  await service().sync(upload.id)
  return { ...upload, assetId }
}

describe('deleting documents', () => {
  it('also deletes a pending replaced asset', async () => {
    const original = await readyUpload()
    const replacement = await service().createUpload({ filename: 'b.mp4', id: original.id, size: 10 })
    expect((await getDoc(ctx, original.id)).replacedAssetId).toBe(original.assetId)

    await ctx.payload.delete({ id: original.id, collection: SLUG, overrideAccess: true })
    expect(ctx.fake.hasAsset(original.assetId)).toBe(false)
    // The pending replacement is deleted too (or, for two-step providers, its upload cancelled).
    expect(ctx.fake.hasAsset(pendingId(replacement))).toBe(false)
  })

  it('keeps provider assets when deleteFromProvider is false', async () => {
    const upload = await readyUpload()
    const options = service().options as { deleteFromProvider: boolean }
    options.deleteFromProvider = false
    try {
      await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
    } finally {
      options.deleteFromProvider = true
    }
    expect(ctx.fake.hasAsset(upload.assetId)).toBe(true)
  })

  it('still deletes the document when the provider fails (and logs it)', async () => {
    const upload = await readyUpload()
    const spy = vi.spyOn(ctx.provider, 'deleteAsset').mockRejectedValueOnce(new Error('provider is down'))
    const log = vi.spyOn(ctx.payload.logger, 'error')
    try {
      await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
    } finally {
      spy.mockRestore()
    }
    const { totalDocs } = await ctx.payload.count({ collection: SLUG, overrideAccess: true, where: { id: { equals: upload.id } } })
    expect(totalDocs).toBe(0)
    expect(log.mock.calls.some(([arg]) => String((arg as { msg?: string }).msg).includes(upload.assetId))).toBe(true)
    log.mockRestore()
  })
})

describe('rollback and validation', () => {
  it('deletes the new asset when the document cannot be written', async () => {
    const before = new Set(ctx.fake.assetIds())
    const spy = vi.spyOn(ctx.payload, 'create').mockRejectedValueOnce(new Error('db down'))
    try {
      await expect(service().createUpload({ filename: 'x.mp4', req: await localReq(), size: 10 })).rejects.toThrow('db down')
    } finally {
      spy.mockRestore()
    }
    expect(ctx.fake.assetIds().filter((id) => !before.has(id))).toEqual([])
  })

  it('refuses to track the same asset twice', async () => {
    const upload = await readyUpload()
    await expect(
      ctx.payload.create({
        collection: SLUG,
        data: { assetId: upload.assetId, provider: ctx.providerId, title: 'duplicate' } as never,
        overrideAccess: true,
      }),
    ).rejects.toThrow()
    // A different provider id may use the same asset id.
    const other = await ctx.payload.create({
      collection: SLUG,
      context: { videoSkipSync: true },
      data: { assetId: upload.assetId, provider: 'other-provider', title: 'elsewhere' } as never,
      overrideAccess: true,
    })
    expect(other.id).toBeTruthy()
    await ctx.payload.delete({ id: other.id, collection: SLUG, overrideAccess: true })
  })

  it('validates server API input', async () => {
    await expect(service().createUpload({ size: 0 })).rejects.toThrow(/size/)
    await expect(service().importFromUrl({ url: 'not a url' })).rejects.toThrow(/absolute URL/)
    await expect(service().importFromUrl({ url: 'ftp://example.com/a.mp4' })).rejects.toThrow(/http or https/)
    await expect(service().getPlayback({ id: 1 } as never)).rejects.toThrow(/not been uploaded/)
    await expect(service().createUpload({ provider: 'nope', size: 10 })).rejects.toThrow(/"nope" is not configured/)
  })

  it('requires an initialised Payload instance (or req) for server API calls', async () => {
    const detached = new VideoService(resolveOptions({ providers: [offlineProvider()] }))
    await expect(detached.sync(1)).rejects.toThrow(/pass `req`/)
  })

  it('rejects non-object JSON bodies', async () => {
    const res = await ctx.api('POST', `/${SLUG}/upload`, {
      as: 'editor',
      body: '[1,2]',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body: '' })).status).toBe(400)
  })
})

describe('endpoint guards', () => {
  it.skipIf(!CAPABILITIES.webhooks)('disables the webhook endpoint without a secret', async () => {
    const res = await ctx.api('POST', `/${SLUG}/webhook/${ctx.providerId}`, { body: { uid: 'x' } })
    expect(res.status).toBe(404)
    const message = ((await res.json()) as any).errors[0].message as string
    expect(message).toMatch(/not configured/)
    // Says how to turn it on, e.g. "Set MUX_WEBHOOK_SECRET (`webhook.secret`)".
    expect(message).toMatch(/Set \w+_SECRET/)
  })

  it.skipIf(!CAPABILITIES.webhooks)('reports webhooks as off in the status endpoint', async () => {
    const res = await ctx.api('GET', `/${SLUG}/webhooks/status`, { as: 'admin' })
    expect(res.status).toBe(200)
    const { providers } = (await res.json()) as { providers: { configured: boolean; provider: string }[] }
    expect(providers.find((p) => p.provider === ctx.providerId)).toMatchObject({ configured: false })
  })

  it('enforces access.upload for imports and replacements', async () => {
    const upload = await readyUpload()
    const access = service().options.access as { upload?: () => boolean }
    access.upload = () => false
    try {
      expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'admin', body: { url: 'https://example.com/a.mp4' } })).status).toBe(403)
      expect((await ctx.api('POST', `/${SLUG}/upload`, { as: 'admin', body: { id: upload.id, size: 10 } })).status).toBe(403)
    } finally {
      delete access.upload
    }
  })

  it('answers 501 for documents whose provider is no longer configured', async () => {
    const doc = await ctx.payload.create({
      collection: SLUG,
      context: { videoSkipSync: true },
      data: { assetId: 'gone-asset', provider: 'removed-provider', readyToStream: true, status: 'ready', title: 'orphan' } as never,
      overrideAccess: true,
    })
    const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(res.status).toBe(501)
    expect(((await res.json()) as any).errors[0].message).toMatch(/"removed-provider" is not configured/)
    // Reads still work; the playback field is just empty.
    expect(((await getDoc(ctx, doc.id)) as any).playback).toBeNull()
    // Deleting it doesn't try to reach a provider.
    await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
  })
})
