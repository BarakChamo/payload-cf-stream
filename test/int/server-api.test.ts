import { buildConfig, getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cfStreamPlugin, getCFStream } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { createTestDatabase } from '../helpers/db.js'
import { setupTestPayload, type TestContext, waitFor } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

const localReq = () => createLocalRequest(ctx.payload)

describe('server API (getCFStream)', () => {
  it('uploads a file from the server and creates a document', async () => {
    const api = getCFStream(ctx.payload)
    const doc = await api.uploadFile({
      data: { title: 'Server upload' },
      file: new Uint8Array([0, 1, 2, 3]),
      filename: 'server.mp4',
      req: await localReq(),
      requireSignedURLs: true,
    })
    expect(doc).toMatchObject({ requireSignedURLs: true, title: 'Server upload' })
    expect(ctx.fake.videos.get(doc.streamUID!)!.meta).toEqual({ name: 'Server upload' })
    await waitFor(() => ctx.fake.videos.get(doc.streamUID!)?.readyToStream)
    const synced = await api.sync(doc.id, await localReq())
    expect(synced.readyToStream).toBe(true)
  })

  it('imports from URL, builds playback and signs tokens', async () => {
    const api = getCFStream(ctx.payload)
    const doc = await api.importFromUrl({ url: 'https://example.com/a.mp4' }) // req is optional
    expect(doc.title).toBe('a')
    const playback = await api.getPlayback(doc)
    expect(playback.urls?.hls).toContain(doc.streamUID)
    const { expiresAt, token } = await api.signToken(doc.streamUID!, { expiresIn: 30 })
    expect(token.split('.')).toHaveLength(3)
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now())
  })

  it('creates upload URLs for custom (non-admin) frontends', async () => {
    const api = getCFStream(ctx.payload)
    const result = await api.createUpload({ filename: 'x.webm', req: await localReq(), size: 42 })
    expect(result).toMatchObject({ method: 'post' })
    const doc = await ctx.payload.findByID({ id: result.id, collection: SLUG, overrideAccess: true })
    expect(doc.streamUID).toBe(result.uid)
  })

  it('cleans up the Cloudflare video if the document cannot be created', async () => {
    const api = getCFStream(ctx.payload)
    const existing = ctx.fake.addVideo()
    await ctx.payload.create({
      collection: SLUG,
      context: { cfStreamSkipSync: true },
      data: { streamUID: existing.uid },
      overrideAccess: true,
    })
    const countBefore = ctx.fake.videos.size
    // Force a unique-constraint failure by making the fake hand out an already-used uid.
    const originalAdd = ctx.fake.videos.set.bind(ctx.fake.videos)
    let forced = false
    ctx.fake.videos.set = (key, value) => {
      if (!forced && key !== existing.uid) {
        forced = true
        value.uid = existing.uid
        ctx.fake.videos.set = originalAdd
        return originalAdd(`dup-${key}`, value)
      }
      return originalAdd(key, value)
    }
    await expect(api.importFromUrl({ req: await localReq(), url: 'https://example.com/b.mp4' })).rejects.toThrow()
    expect(ctx.fake.videos.size).toBeLessThanOrEqual(countBefore + 1)
  })
})

