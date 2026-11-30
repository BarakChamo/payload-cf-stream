import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getCFStream } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload({ pluginOptions: { syncPendingTask: true } })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const localReq = () => createLocalRequest(ctx.payload)
const getDoc = (id: number | string) => ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }) as Promise<any>

const clearPending = async () => {
  // Settle everything from previous tests so counts are exact.
  const { docs } = await ctx.payload.find({ collection: SLUG, limit: 0, overrideAccess: true, pagination: false })
  for (const doc of docs as any[]) {
    await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
  }
}

describe('syncPending (no webhooks needed)', () => {
  it('moves processing documents to ready and marks vanished videos as error', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    const processing = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    const vanished = await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
    const ready = await api.createUpload({ filename: 'c.mp4', req: await localReq(), size: 10 })
    ctx.fake.setState(ready.uid, 'ready')
    await api.sync(ready.id)

    ctx.fake.setState(processing.uid, 'ready')
    ctx.fake.videos.delete(vanished.uid)
    const before = ctx.fake.requests.length

    const result = await api.syncPending()
    expect(result).toEqual({ checked: 2, failed: 0, missing: 1 })
    // Ready documents are not re-fetched.
    const fetched = ctx.fake.requests.slice(before).filter((r) => r.method === 'GET').map((r) => r.path)
    expect(fetched.some((p) => p.endsWith(ready.uid))).toBe(false)

    expect(await getDoc(processing.id)).toMatchObject({ readyToStream: true, status: 'ready' })
    expect(await getDoc(vanished.id)).toMatchObject({
      error: { code: 'notFound' },
      readyToStream: false,
      status: 'error',
    })
    // Nothing left to do.
    expect(await api.syncPending()).toEqual({ checked: 0, failed: 0, missing: 0 })
  })

  it('respects the limit and counts API failures without aborting', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    const a = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
    expect((await api.syncPending({ limit: 1 })).checked).toBe(1)

    const spy = vi.spyOn(api.client, 'getVideo').mockRejectedValueOnce(new Error('network down'))
    try {
      expect(await api.syncPending()).toEqual({ checked: 2, failed: 1, missing: 0 })
    } finally {
      spy.mockRestore()
    }
    expect((await getDoc(a.id)).status).toBe('pendingupload')
  })

  it('POST /sync-pending requires update access', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    ctx.fake.setState(upload.uid, 'ready')

    expect((await ctx.api('POST', `/${SLUG}/sync-pending`, { as: 'viewer' })).status).toBe(403)
    expect((await ctx.api('POST', `/${SLUG}/sync-pending`)).status).toBe(403)
    const res = await ctx.api('POST', `/${SLUG}/sync-pending?limit=10`, { as: 'editor' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ checked: 1, failed: 0, missing: 0 })
    expect((await getDoc(upload.id)).status).toBe('ready')
  })

  it('registers a Payload jobs task that syncs pending videos', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    ctx.fake.setState(upload.uid, 'ready')

    const tasks = ctx.payload.config.jobs?.tasks ?? []
    expect(tasks.map((t) => t.slug)).toContain('cfStreamSyncPending')

    const jobs = ctx.payload.jobs as any
    await jobs.queue({ input: {}, overrideAccess: true, task: 'cfStreamSyncPending' })
    await jobs.run({ overrideAccess: true })
    expect(await getDoc(upload.id)).toMatchObject({ readyToStream: true, status: 'ready' })
  })
})

describe('adoptExisting', () => {
  it('creates documents for untracked Cloudflare videos across pages, and is idempotent', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    const tracked = await api.createUpload({ filename: 'tracked.mp4', req: await localReq(), size: 10 })
    const existing = [
      ctx.fake.addVideo({ created: '2025-01-01T00:00:00.000Z', meta: { name: 'Old intro' } }),
      ctx.fake.addVideo({ created: '2025-01-02T00:00:00.000Z', creator: 'team-a' }),
    ]
    ctx.fake.setState(existing[0]!.uid, 'ready')

    const result = await api.adoptExisting()
    expect(result.created).toBe(2)
    expect(result.skipped).toBeGreaterThanOrEqual(1) // the tracked upload

    const adopted = await ctx.payload.find({
      collection: SLUG,
      overrideAccess: true,
      where: { streamUID: { in: existing.map((v) => v.uid) } },
    })
    expect(adopted.docs).toHaveLength(2)
    const intro = adopted.docs.find((d: any) => d.streamUID === existing[0]!.uid) as any
    expect(intro).toMatchObject({ readyToStream: true, status: 'ready', title: 'Old intro' })
    const untitled = adopted.docs.find((d: any) => d.streamUID === existing[1]!.uid) as any
    expect(untitled.title).toBe(existing[1]!.uid)

    // Second run: nothing new, and nothing deleted on Cloudflare.
    expect((await api.adoptExisting()).created).toBe(0)
    expect(ctx.fake.videos.has(tracked.uid)).toBe(true)
    expect(existing.every((v) => ctx.fake.videos.has(v.uid))).toBe(true)
  })

  it('filters by creator', async () => {
    await clearPending()
    const api = getCFStream(ctx.payload)
    ctx.fake.addVideo({ creator: 'team-b' })
    ctx.fake.addVideo({ creator: 'someone-else' })
    expect(await api.adoptExisting({ creator: 'team-b' })).toEqual({ created: 1, skipped: 0 })
  })
})
