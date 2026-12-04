/**
 * Uploads, imports, replacement and manual sync through the REST API, for any provider.
 * Protocol details (upload URLs, tus) are covered per provider, e.g. in cloudflare/upload.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { assetOf, CAPABILITIES, getDoc, pendingId, setupTestPayload, SLUG, type TestContext, USERS, waitFor } from '../helpers/payload.js'

let ctx: TestContext
let allowUpload = true

beforeAll(async () => {
  ctx = await setupTestPayload({ pluginOptions: { access: { upload: () => allowUpload } } })
})
afterAll(async () => {
  await ctx?.cleanup()
})
beforeEach(() => {
  allowUpload = true
})

type UploadBody = { assetId?: string; id: number | string; provider: string; upload: { protocol: string; ref: { assetId?: string; uploadId?: string } } }

const uploadJson = async (body: object, as: 'admin' | 'editor' | 'viewer' | undefined = 'editor') => {
  const res = await ctx.api('POST', `/${SLUG}/upload`, { as, body })
  return { body: (await res.json()) as Record<string, any> & UploadBody, res }
}

/** Finishes an upload, marks its asset ready at the provider and syncs its document. */
const settle = async (body: UploadBody) => {
  const { assetId } = ctx.fake.simulateUpload(body.upload.ref)
  ctx.fake.setStatus(assetId, 'ready')
  const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
  return ((await res.json()) as { doc: Record<string, any> }).doc
}

describe('POST /upload (direct creator uploads)', () => {
  it('creates an upload and a waiting document', async () => {
    const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 1000 })
    expect(res.status).toBe(201)
    expect(body.provider).toBe(ctx.providerId)
    expect(CAPABILITIES.uploadProtocols).toContain(body.upload.protocol)
    expect(body.upload.ref.assetId ?? null).toBe(body.assetId ?? null)

    const doc = await getDoc(ctx, body.id)
    expect(doc).toMatchObject({
      provider: ctx.providerId,
      readyToStream: false,
      signedPlayback: false,
      size: 1000,
      status: 'waiting',
      title: 'Holiday clip',
    })
    expect(doc.assetId ?? doc.uploadId).toBeTruthy()
  })

  it('stores the uploading user as creator', async () => {
    const editor = await ctx.payload.find({
      collection: 'users',
      overrideAccess: true,
      where: { email: { equals: USERS.editor.email } },
    })
    const { body } = await uploadJson({ size: 10, title: 'Explicit title' })
    const doc = await getDoc(ctx, body.id)
    expect(doc.creator).toBe(String(editor.docs[0]!.id))
    expect(doc.title).toBe('Explicit title')
  })

  it("signs uploads by the provider's setting, not the request", async () => {
    const options = (ctx.provider as unknown as { options: { signedPlayback?: boolean } }).options
    const before = options.signedPlayback
    try {
      const ignored = await uploadJson({ signedPlayback: !before, size: 10 })
      expect((await getDoc(ctx, ignored.body.id)).signedPlayback).toBe(Boolean(before))
      options.signedPlayback = true
      const signed = await uploadJson({ size: 10 })
      expect((await getDoc(ctx, signed.body.id)).signedPlayback).toBe(true)
    } finally {
      options.signedPlayback = before
    }
  })

  it('syncs the document to ready once the provider has processed the video', async () => {
    const { body } = await uploadJson({ filename: 'small.mp4', size: 3 })
    const doc = await settle(body)
    expect(doc).toMatchObject({ provider: ctx.providerId, readyToStream: true, status: 'ready' })
    expect(doc.duration).toBeGreaterThan(0)
    expect(doc.lastSyncedAt).toBeTruthy()
  })

  it('replaces a ready video, keeping the old one until the replacement is ready', async () => {
    const first = await uploadJson({ size: 10, title: 'Keep my title' })
    const firstAssetId = (await settle(first.body)).assetId as string

    const second = await uploadJson({ id: first.body.id, size: 20 })
    expect(second.res.status).toBe(201)
    expect(second.body.id).toBe(first.body.id)
    expect(pendingId(second.body)).toBeTruthy()
    expect(pendingId(second.body)).not.toBe(firstAssetId)
    // The old asset survives while the replacement is pending (e.g. if the upload is cancelled).
    expect(ctx.fake.hasAsset(firstAssetId)).toBe(true)
    expect(await getDoc(ctx, first.body.id)).toMatchObject({
      assetId: second.body.assetId ?? null,
      replacedAssetId: firstAssetId,
      size: 20,
      status: 'waiting',
      title: 'Keep my title',
    })

    const replaced = await settle(second.body)
    expect(replaced).toMatchObject({ readyToStream: true, replacedAssetId: null })
    expect(replaced.assetId).not.toBe(firstAssetId)
    expect(ctx.fake.hasAsset(firstAssetId)).toBe(false)
  })

  it('discards a never-finished upload immediately when replaced again', async () => {
    const first = await uploadJson({ size: 10 })
    const second = await uploadJson({ id: first.body.id, size: 20 })
    // Deleted, or (two-step providers) the pending upload cancelled.
    expect(ctx.fake.hasAsset(pendingId(first.body))).toBe(false)
    expect(await getDoc(ctx, first.body.id)).toMatchObject({ assetId: second.body.assetId ?? null, replacedAssetId: null })
  })

  it('validates input', async () => {
    expect((await uploadJson({})).res.status).toBe(400)
    expect((await uploadJson({ size: -1 })).res.status).toBe(400)
    expect((await uploadJson({ provider: 'nope', size: 10 })).res.status).toBe(400)
    const res = await ctx.api('POST', `/${SLUG}/upload`, {
      as: 'editor',
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(400)
  })

  it('enforces collection create/update access', async () => {
    expect((await uploadJson({ size: 10 }, 'viewer')).res.status).toBe(403)
    expect((await ctx.api('POST', `/${SLUG}/upload`, { body: { size: 10 } })).status).toBe(403)
    const { body } = await uploadJson({ size: 10 })
    expect((await uploadJson({ id: body.id, size: 10 }, 'viewer')).res.status).toBe(403)
  })

  it('enforces the access.upload option', async () => {
    allowUpload = false
    const { res } = await uploadJson({ size: 10 }, 'admin')
    expect(res.status).toBe(403)
  })
})

describe.skipIf(!CAPABILITIES.importFromUrl)('POST /import (copy from URL)', () => {
  it('imports a video by URL and tracks it to ready', async () => {
    const res = await ctx.api('POST', `/${SLUG}/import`, {
      as: 'editor',
      body: { url: 'https://example.com/media/My%20Trailer.mp4' },
    })
    expect(res.status).toBe(201)
    const { doc } = (await res.json()) as { doc: Record<string, any> }
    expect(doc).toMatchObject({ provider: ctx.providerId, title: 'My Trailer' })
    // Cloudflare queues the download; Mux reports the asset as preparing straight away.
    expect(['queued', 'processing']).toContain(doc.status)
    await waitFor(async () => {
      const synced = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
      return ((await synced.json()) as any).doc.status === 'ready'
    })
  })

  it('validates the URL and access', async () => {
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: {} })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { url: 'nope' } })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { url: 'ftp://x/y.mp4' } })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'viewer', body: { url: 'https://x/y.mp4' } })).status).toBe(403)
  })
})

describe('POST /:id/sync', () => {
  it('records provider processing errors', async () => {
    const { body } = await uploadJson({ size: 10 })
    ctx.fake.setStatus(assetOf(ctx, body), 'error', { code: 'ERR_NON_VIDEO', message: 'The upload is not a video' })
    const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
    expect(((await res.json()) as any).doc).toMatchObject({
      error: { code: 'ERR_NON_VIDEO', message: 'The upload is not a video' },
      readyToStream: false,
      status: 'error',
    })
  })

  it('requires update access and returns 404 for unknown ids', async () => {
    const { body } = await uploadJson({ size: 10 })
    expect((await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'viewer' })).status).toBe(403)
    const missing = typeof body.id === 'number' ? 999999 : '64b7f0f0f0f0f0f0f0f0f0f0'
    expect((await ctx.api('POST', `/${SLUG}/${missing}/sync`, { as: 'admin' })).status).toBe(404)
  })

  it('returns 404 when the asset vanished at the provider', async () => {
    const { body } = await uploadJson({ size: 10 })
    ctx.fake.removeAsset(pendingId(body))
    expect((await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })).status).toBe(404)
  })

  it('is a no-op for documents without a video', async () => {
    const doc = await ctx.payload.create({ collection: SLUG, data: { title: 'empty' } as never, overrideAccess: true })
    const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(res.status).toBe(200)
  })
})
