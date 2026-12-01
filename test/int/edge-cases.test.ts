/**
 * Failure paths and less common branches: Cloudflare clean-up on delete, rollback when the document
 * write fails, validation, disabled webhooks, size limits and pagination.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { StreamVideo } from '../../src/cloudflare/types.js'

import { CFStreamService, getCFStream } from '../../src/index.js'
import { resolveOptions } from '../../src/options.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
let ctx: TestContext

// No webhook secret on purpose.
beforeAll(async () => {
  ctx = await setupTestPayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

const service = () => getCFStream(ctx.payload)
const localReq = () => createLocalRequest(ctx.payload)
const readyUpload = async () => {
  const upload = await service().createUpload({ filename: 'a.mp4', size: 10 })
  ctx.fake.setState(upload.uid, 'ready')
  await service().sync(upload.id)
  return upload
}

describe('deleting documents', () => {
  it('also deletes a pending replaced video', async () => {
    const original = await readyUpload()
    const replacement = await service().createUpload({ filename: 'b.mp4', id: original.id, size: 10 })
    const doc = await ctx.payload.findByID({ id: original.id, collection: SLUG, overrideAccess: true })
    expect(doc.replacedStreamUID).toBe(original.uid)

    await ctx.payload.delete({ id: original.id, collection: SLUG, overrideAccess: true })
    expect(ctx.fake.videos.has(original.uid)).toBe(false)
    expect(ctx.fake.videos.has(replacement.uid)).toBe(false)
  })

  it('keeps Cloudflare videos when deleteFromCloudflare is false', async () => {
    const upload = await readyUpload()
    const options = service().options as { deleteFromCloudflare: boolean }
    options.deleteFromCloudflare = false
    try {
      await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
    } finally {
      options.deleteFromCloudflare = true
    }
    expect(ctx.fake.videos.has(upload.uid)).toBe(true)
  })

  it('still deletes the document when Cloudflare fails (and logs it)', async () => {
    const upload = await readyUpload()
    const spy = vi.spyOn(service().client, 'deleteVideo').mockRejectedValueOnce(new Error('Cloudflare is down'))
    const log = vi.spyOn(ctx.payload.logger, 'error')
    try {
      await ctx.payload.delete({ id: upload.id, collection: SLUG, overrideAccess: true })
    } finally {
      spy.mockRestore()
    }
    const { totalDocs } = await ctx.payload.count({ collection: SLUG, overrideAccess: true, where: { id: { equals: upload.id } } })
    expect(totalDocs).toBe(0)
    expect(log.mock.calls.some(([arg]) => String((arg as { msg?: string }).msg).includes(upload.uid))).toBe(true)
    log.mockRestore()
  })
})

describe('rollback and validation', () => {
  it('deletes the new Cloudflare video when the document cannot be written', async () => {
    const before = new Set(ctx.fake.videos.keys())
    const spy = vi.spyOn(ctx.payload, 'create').mockRejectedValueOnce(new Error('db down'))
    try {
      await expect(service().createUpload({ filename: 'x.mp4', req: await localReq(), size: 10 })).rejects.toThrow('db down')
    } finally {
      spy.mockRestore()
    }
    expect([...ctx.fake.videos.keys()].filter((uid) => !before.has(uid))).toEqual([])
  })

  it('validates server API input', async () => {
    await expect(service().createUpload({ size: 0 })).rejects.toThrow(/size/)
    await expect(service().importFromUrl({ url: 'not a url' })).rejects.toThrow(/absolute URL/)
    await expect(service().importFromUrl({ url: 'ftp://example.com/a.mp4' })).rejects.toThrow(/http or https/)
    await expect(service().getPlayback({ id: 1 } as never)).rejects.toThrow(/not been uploaded/)
  })

  it('requires an initialised Payload instance (or req) for server API calls', async () => {
    const detached = new CFStreamService(resolveOptions({ accountId: 'a', apiToken: 't' }))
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
  it('disables the webhook endpoint without a secret', async () => {
    const res = await ctx.api('POST', `/${SLUG}/webhook`, { body: { uid: 'x' } })
    expect(res.status).toBe(404)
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

  it('rejects caption files over 10MB', async () => {
    const upload = await readyUpload()
    const big = `WEBVTT\n\n${'x'.repeat(10 * 1024 * 1024)}`
    const res = await ctx.api('PUT', `/${SLUG}/${upload.id}/captions/en`, {
      as: 'editor',
      body: big,
      headers: { 'content-type': 'text/vtt' },
    })
    expect(res.status).toBe(413)
  })
})

describe('adoptExisting pagination', () => {
  it('walks pages using the last created timestamp', async () => {
    const page = (n: number, offset: number): StreamVideo[] =>
      Array.from({ length: n }, (_, i) => ({
        created: new Date(Date.UTC(2024, 0, 1) - (offset + i) * 1000).toISOString(),
        uid: `${(offset + i).toString(16).padStart(32, '0')}`,
      })) as StreamVideo[]
    const first = page(1000, 0)
    const second = page(3, 1000)
    const list = vi
      .spyOn(service().client, 'listVideos')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
    // Pretend everything is tracked already so the test doesn't create 1003 documents.
    const find = vi.spyOn(service(), 'findDocByUID').mockResolvedValue({ id: 1 } as never)
    try {
      expect(await service().adoptExisting()).toEqual({ created: 0, skipped: 1003 })
      expect(list).toHaveBeenCalledTimes(2)
      expect(list.mock.calls[1]![0]).toMatchObject({ before: first.at(-1)!.created })
    } finally {
      list.mockRestore()
      find.mockRestore()
    }
  })
})
