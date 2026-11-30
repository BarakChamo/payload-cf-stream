import * as tus from 'tus-js-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext, USERS, waitFor } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
let ctx: TestContext
let allowUpload = true

beforeAll(async () => {
  ctx = await setupTestPayload({
    pluginOptions: {
      access: { upload: () => allowUpload },
      upload: { directUploadMaxBytes: 1024 * 1024, maxDurationSeconds: 600, tusChunkSize: 5 * 1024 * 1024 },
    },
  })
})
afterAll(async () => {
  await ctx?.cleanup()
})
beforeEach(() => {
  allowUpload = true
})

const uploadJson = async (body: object, as: 'admin' | 'editor' | 'viewer' | undefined = 'editor') => {
  const res = await ctx.api('POST', `/${SLUG}/upload`, { as, body })
  return { body: (await res.json()) as Record<string, any>, res }
}

describe('POST /upload (direct creator uploads)', () => {
  it('creates a basic upload + pending document for small files', async () => {
    const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 1000 })
    expect(res.status).toBe(201)
    expect(body).toMatchObject({ method: 'post' })
    expect(body.uploadURL).toBe(`${ctx.fake.url}/upload/${body.uid}`)

    const doc = await ctx.payload.findByID({ id: body.id, collection: SLUG, overrideAccess: true })
    expect(doc).toMatchObject({
      readyToStream: false,
      requireSignedURLs: false,
      size: 1000,
      status: 'pendingupload',
      streamUID: body.uid,
      title: 'Holiday clip',
    })

    const video = ctx.fake.videos.get(body.uid)!
    expect(video.maxDurationSeconds).toBe(600)
    expect(video.meta).toEqual({ name: 'Holiday clip' })
    expect(video.uploadExpiry).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  })

  it('stores the uploading user as creator', async () => {
    const editor = await ctx.payload.find({
      collection: 'users',
      overrideAccess: true,
      where: { email: { equals: USERS.editor.email } },
    })
    const { body } = await uploadJson({ size: 10, title: 'Explicit title' })
    const doc = await ctx.payload.findByID({ id: body.id, collection: SLUG, overrideAccess: true })
    expect(doc.creator).toBe(String(editor.docs[0]!.id))
    expect(doc.title).toBe('Explicit title')
  })

  it('uses tus for files above directUploadMaxBytes', async () => {
    const { body, res } = await uploadJson({ filename: 'big.mov', requireSignedURLs: true, size: 6 * 1024 * 1024 })
    expect(res.status).toBe(201)
    expect(body).toMatchObject({ method: 'tus', tusChunkSize: 5 * 1024 * 1024 })
    expect(body.uploadURL).toBe(`${ctx.fake.url}/tus/${body.uid}`)
    const video = ctx.fake.videos.get(body.uid)!
    expect(video.requireSignedURLs).toBe(true)
    expect(video.meta).toEqual({ name: 'big' })
  })

  it('end-to-end: browser POST upload → processing → sync to ready', async () => {
    const { body } = await uploadJson({ filename: 'small.mp4', size: 3 })
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }), 'small.mp4')
    const uploadRes = await fetch(body.uploadURL, { body: form, method: 'POST' })
    expect(uploadRes.status).toBe(200)

    const doc = await waitFor(async () => {
      const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
      const json = (await res.json()) as { doc: Record<string, any> }
      return json.doc.readyToStream ? json.doc : null
    })
    expect(doc).toMatchObject({
      duration: 5,
      encodingProgress: 100,
      height: 720,
      readyToStream: true,
      status: 'ready',
      width: 1280,
    })
    expect(doc!.uploadedAt).toBeTruthy()
    expect(doc!.readyAt).toBeTruthy()
    expect(doc!.lastSyncedAt).toBeTruthy()
  })

  it('end-to-end: resumable tus upload with tus-js-client in chunks', async () => {
    const size = 6 * 1024 * 1024 + 123
    const { body } = await uploadJson({ filename: 'resumable.mp4', size })
    expect(body.method).toBe('tus')
    const data = Buffer.alloc(size, 7)
    await new Promise<void>((resolve, reject) => {
      const upload = new tus.Upload(data, {
        chunkSize: body.tusChunkSize,
        onError: reject,
        onSuccess: () => resolve(),
        retryDelays: [],
        uploadSize: size,
        uploadUrl: body.uploadURL,
      })
      upload.start()
    })
    const patches = ctx.fake.requests.filter((r) => r.method === 'PATCH' && r.path === `/tus/${body.uid}`)
    expect(patches).toHaveLength(2)
    await waitFor(() => ctx.fake.videos.get(body.uid)?.readyToStream)
    const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'admin' })
    expect(((await res.json()) as any).doc).toMatchObject({ readyToStream: true, size })
  })

  it('replaces a ready video, keeping the old one until the replacement is ready', async () => {
    const first = await uploadJson({ size: 10, title: 'Keep my title' })
    ctx.fake.setState(first.body.uid, 'ready')
    await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })

    const second = await uploadJson({ id: first.body.id, size: 20 })
    expect(second.res.status).toBe(201)
    expect(second.body.id).toBe(first.body.id)
    expect(second.body.uid).not.toBe(first.body.uid)
    // Old video survives while the replacement is pending (e.g. if the upload is cancelled)
    expect(ctx.fake.videos.has(first.body.uid)).toBe(true)
    const pending = await ctx.payload.findByID({ id: first.body.id, collection: SLUG, overrideAccess: true })
    expect(pending).toMatchObject({
      replacedStreamUID: first.body.uid,
      size: 20,
      status: 'pendingupload',
      streamUID: second.body.uid,
      title: 'Keep my title',
    })

    ctx.fake.setState(second.body.uid, 'ready')
    const res = await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })
    expect(((await res.json()) as any).doc).toMatchObject({ readyToStream: true, replacedStreamUID: null })
    expect(ctx.fake.videos.has(first.body.uid)).toBe(false)
  })

  it('discards a never-finished upload immediately when replaced again', async () => {
    const first = await uploadJson({ size: 10 })
    const second = await uploadJson({ id: first.body.id, size: 20 })
    expect(ctx.fake.videos.has(first.body.uid)).toBe(false)
    const doc = await ctx.payload.findByID({ id: first.body.id, collection: SLUG, overrideAccess: true })
    expect(doc).toMatchObject({ replacedStreamUID: null, streamUID: second.body.uid })
  })

  it('validates input', async () => {
    expect((await uploadJson({})).res.status).toBe(400)
    expect((await uploadJson({ size: -1 })).res.status).toBe(400)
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

  it('surfaces Cloudflare errors as 502 with details', async () => {
    const original = ctx.fake.apiToken
    ;(ctx.fake as unknown as { apiToken: string }).apiToken = 'rotated'
    try {
      const { body, res } = await uploadJson({ size: 10 })
      expect(res.status).toBe(502)
      expect(body.cloudflareErrors).toEqual([{ code: 10002, message: 'Authorization Failure' }])
    } finally {
      ;(ctx.fake as unknown as { apiToken: string }).apiToken = original
    }
  })
})

describe('POST /import (copy from URL)', () => {
  it('imports a video by URL and tracks it to ready', async () => {
    const res = await ctx.api('POST', `/${SLUG}/import`, {
      as: 'editor',
      body: { url: 'https://example.com/media/My%20Trailer.mp4' },
    })
    expect(res.status).toBe(201)
    const { doc } = (await res.json()) as { doc: Record<string, any> }
    expect(doc).toMatchObject({ status: 'downloading', title: 'My Trailer' })
    expect(ctx.fake.videos.get(doc.streamUID)!.meta).toEqual({ name: 'My Trailer' })
    await waitFor(() => ctx.fake.videos.get(doc.streamUID)?.readyToStream)
    const synced = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })
    expect(((await synced.json()) as any).doc.status).toBe('ready')
  })

  it('validates the URL and access', async () => {
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: {} })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { url: 'nope' } })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { url: 'ftp://x/y.mp4' } })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/import`, { as: 'viewer', body: { url: 'https://x/y.mp4' } })).status).toBe(403)
  })
})

describe('POST /:id/sync', () => {
  it('records Cloudflare processing errors', async () => {
    const { body } = await uploadJson({ size: 10 })
    ctx.fake.setState(body.uid, 'error', { code: 'ERR_NON_VIDEO', text: 'The upload is not a video' })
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

  it('is a no-op for documents without a video', async () => {
    const doc = await ctx.payload.create({ collection: SLUG, data: { title: 'empty' }, overrideAccess: true })
    const res = await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' })
    expect(res.status).toBe(200)
  })
})
