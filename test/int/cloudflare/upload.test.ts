/** Cloudflare upload protocols: basic POST and tus, the settings Cloudflare receives, and API errors. */
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
import { createLocalRequest } from '../../../src/utils/localReq.js'
import { setupCloudflarePayload, SLUG, waitFor } from '../../helpers/payload.js'

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
  ctx = await setupCloudflarePayload({
    providerOptions: { upload: { directUploadMaxBytes: 1024 * 1024, maxDurationSeconds: 600, tusChunkSize: 5 * 1024 * 1024 } },
  })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const uploadJson = async (body: object) => {
  const res = await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body })
  return { body: (await res.json()) as Record<string, any>, res }
}

describe('Cloudflare direct uploads', () => {
  it('creates a basic (POST) upload for small files', async () => {
    const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 1000 })
    expect(res.status).toBe(201)
    // The file is sent named after the title: Cloudflare renames the video after the uploaded file.
    const doc = await ctx.payload.findByID({ id: body.id, collection: SLUG, overrideAccess: true })
    expect(body.upload).toEqual({ fileName: doc.title, protocol: 'post', ref: { assetId: body.assetId }, url: `${ctx.fake.url}/upload/${body.assetId}` })
    expect(doc).toMatchObject({ assetId: body.assetId, provider: 'cloudflare', status: 'waiting' })

    const video = ctx.fake.videos.get(body.assetId)!
    expect(video.maxDurationSeconds).toBe(600)
    expect(video.meta).toEqual({ name: 'Holiday clip' })
    expect(video.uploadExpiry).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  })

  it('uses tus for files above directUploadMaxBytes, signed when the provider is', async () => {
    const options = ctx.provider.options as { signedPlayback?: boolean }
    options.signedPlayback = true
    try {
      const { body, res } = await uploadJson({ filename: 'big.mov', size: 6 * 1024 * 1024 })
      expect(res.status).toBe(201)
      expect(body.upload).toMatchObject({ chunkSize: 5 * 1024 * 1024, protocol: 'tus', uploadUrl: `${ctx.fake.url}/tus/${body.assetId}` })
      const video = ctx.fake.videos.get(body.assetId)!
      expect(video.requireSignedURLs).toBe(true)
      expect(video.meta).toEqual({ name: 'big' })
    } finally {
      options.signedPlayback = undefined
    }
  })

  it('sets custom meta on tus uploads right after creating them', async () => {
    const before = ctx.fake.requests.length
    const result = await getVideo(ctx.payload).createUpload({
      data: { meta: { campaign: 'spring', 'x-ref': 42 } } as never,
      filename: 'meta.mov',
      req: await createLocalRequest(ctx.payload),
      size: 6 * 1024 * 1024,
    })
    expect(result.upload.protocol).toBe('tus')
    const video = ctx.fake.videos.get(result.assetId!)!
    expect(video.status?.state).toBe('pendingupload')
    expect(video.meta).toEqual({ campaign: 'spring', name: 'meta', 'x-ref': 42 })
    const writes = ctx.fake.requests.slice(before).filter((r) => r.method === 'POST').map((r) => r.path)
    expect(writes).toEqual([
      expect.stringMatching(/\/stream\?direct_user=true$/),
      expect.stringMatching(new RegExp(`/stream/${result.assetId}$`)),
    ])
  })

  it('makes no update call for tus uploads that only have a name', async () => {
    const before = ctx.fake.requests.length
    const { body } = await uploadJson({ filename: 'plain.mov', size: 6 * 1024 * 1024 })
    expect(ctx.fake.requests.slice(before).filter((r) => r.path.endsWith(`/stream/${body.assetId}`))).toEqual([])
  })

  it('server uploads send every setting when the upload is created, with no update afterwards', async () => {
    const options = ctx.provider.options as { signedPlayback?: boolean; upload: { watermarkUID?: string } }
    options.signedPlayback = true
    options.upload.watermarkUID = 'wm-profile'
    try {
      const before = ctx.fake.requests.length
      const doc = await getVideo(ctx.payload).uploadFile({
        data: { meta: { campaign: 'spring' }, title: 'Server clip' } as never,
        file: new Uint8Array([1, 2, 3, 4]),
        filename: 'server.mp4',
        req: await createLocalRequest(ctx.payload),
      })
      const video = ctx.fake.videos.get(doc.assetId!)!
      expect(video).toMatchObject({
        maxDurationSeconds: 600,
        meta: { campaign: 'spring', name: 'Server clip' },
        requireSignedURLs: true,
        size: expect.any(Number),
        watermark: { uid: 'wm-profile' },
      })
      expect(video.uploadExpiry).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
      expect(doc.signedPlayback).toBe(true)
      const calls = ctx.fake.requests.slice(before).filter((r) => r.path.includes(doc.assetId!) || r.path.endsWith('/direct_upload'))
      expect(calls.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([
        expect.stringMatching(/\/stream\/direct_upload$/),
        `/upload/${doc.assetId}`,
      ])
    } finally {
      options.signedPlayback = undefined
      options.upload.watermarkUID = undefined
    }
  })

  it('end-to-end: browser POST upload → processing → sync to ready', async () => {
    const { body } = await uploadJson({ filename: 'small.mp4', size: 3 })
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' }), 'small.mp4')
    const uploadRes = await fetch(body.upload.url, { body: form, method: 'POST' })
    expect(uploadRes.status).toBe(200)

    const doc = await waitFor(async () => {
      const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })
      const json = (await res.json()) as { doc: Record<string, any> }
      return json.doc.readyToStream ? json.doc : null
    })
    expect(doc).toMatchObject({
      duration: 5,
      height: 720,
      progress: 100,
      readyToStream: true,
      status: 'ready',
      width: 1280,
    })
    expect(doc!.uploadedAt).toBeTruthy()
    expect(doc!.readyAt).toBeTruthy()
    expect(doc!.lastSyncedAt).toBeTruthy()
    expect(doc!.providerData).toMatchObject({ uid: body.assetId })
  })

  it('end-to-end: resumable tus upload with tus-js-client in chunks', async () => {
    const size = 6 * 1024 * 1024 + 123
    const { body } = await uploadJson({ filename: 'resumable.mp4', size })
    expect(body.upload.protocol).toBe('tus')
    const data = Buffer.alloc(size, 7)
    await new Promise<void>((resolve, reject) => {
      const upload = new tus.Upload(data, {
        chunkSize: body.upload.chunkSize,
        onError: reject,
        onSuccess: () => resolve(),
        retryDelays: [],
        uploadSize: size,
        uploadUrl: body.upload.uploadUrl,
      })
      upload.start()
    })
    const patches = ctx.fake.requests.filter((r) => r.method === 'PATCH' && r.path === `/tus/${body.assetId}`)
    expect(patches).toHaveLength(2)
    await waitFor(() => ctx.fake.videos.get(body.assetId)?.readyToStream)
    const res = await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'admin' })
    expect(((await res.json()) as any).doc).toMatchObject({ readyToStream: true, size })
  })

  it('surfaces Cloudflare errors as 502 with details', async () => {
    const original = ctx.fake.apiToken
    ;(ctx.fake as unknown as { apiToken: string }).apiToken = 'rotated'
    try {
      const { body, res } = await uploadJson({ size: 10 })
      expect(res.status).toBe(502)
      expect(body.provider).toBe('cloudflare')
      expect(body.providerErrors).toEqual([{ code: 10002, message: 'Authorization Failure' }])
    } finally {
      ;(ctx.fake as unknown as { apiToken: string }).apiToken = original
    }
  })
})

describe('Cloudflare import by URL', () => {
  it('reports `downloading` as queued and names the video', async () => {
    const res = await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { url: 'https://example.com/media/My%20Trailer.mp4' } })
    const { doc } = (await res.json()) as { doc: Record<string, any> }
    expect(doc).toMatchObject({ providerData: { status: { state: 'downloading' } }, status: 'queued' })
    expect(ctx.fake.videos.get(doc.assetId)!.meta).toEqual({ name: 'My Trailer' })
  })
})
