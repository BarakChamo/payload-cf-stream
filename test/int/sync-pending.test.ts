import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getVideo } from '../../src/index.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { CAPABILITIES, pendingId, setupTestPayload, SLUG, type TestContext } from '../helpers/payload.js'

let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload({ pluginOptions: { syncPendingTask: true } })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const localReq = () => createLocalRequest(ctx.payload)
const getDoc = (id: number | string) => ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }) as Promise<any>

/** Lets the provider receive the file of an upload, returning its asset id. */
const uploaded = (upload: { upload: { ref: { assetId?: null | string; uploadId?: null | string } } }) =>
  ctx.fake.simulateUpload(upload.upload.ref).assetId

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
    const api = getVideo(ctx.payload)
    const processing = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    const vanished = await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
    const ready = await api.createUpload({ filename: 'c.mp4', req: await localReq(), size: 10 })
    const readyId = uploaded(ready)
    ctx.fake.setStatus(readyId, 'ready')
    await api.sync(ready.id)

    ctx.fake.setStatus(uploaded(processing), 'ready')
    ctx.fake.removeAsset(pendingId(vanished))
    const before = ctx.fake.requests.length

    const result = await api.syncPending()
    expect(result).toEqual({ checked: 2, failed: 0, missing: 1 })
    // Ready documents are not re-fetched.
    const fetched = ctx.fake.requests.slice(before).filter((r) => r.method === 'GET').map((r) => r.path)
    expect(fetched.some((p) => p.includes(readyId))).toBe(false)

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
    const api = getVideo(ctx.payload)
    const a = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    await api.createUpload({ filename: 'b.mp4', req: await localReq(), size: 10 })
    expect((await api.syncPending({ limit: 1 })).checked).toBe(1)

    // The first provider call for a pending video: resolving the upload (Mux) or reading the asset.
    const method = ctx.provider.resolveUpload ? 'resolveUpload' : 'getAsset'
    const spy = vi.spyOn(ctx.provider, method).mockRejectedValueOnce(new Error('network down'))
    try {
      expect(await api.syncPending()).toEqual({ checked: 2, failed: 1, missing: 0 })
    } finally {
      spy.mockRestore()
    }
    expect((await getDoc(a.id)).status).toBe('waiting')
  })

  it('POST /sync-pending requires update access', async () => {
    await clearPending()
    const api = getVideo(ctx.payload)
    const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    ctx.fake.setStatus(uploaded(upload), 'ready')

    expect((await ctx.api('POST', `/${SLUG}/sync-pending`, { as: 'viewer' })).status).toBe(403)
    expect((await ctx.api('POST', `/${SLUG}/sync-pending`)).status).toBe(403)
    const res = await ctx.api('POST', `/${SLUG}/sync-pending?limit=10`, { as: 'editor' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ checked: 1, failed: 0, missing: 0 })
    expect((await getDoc(upload.id)).status).toBe('ready')
  })

  it('registers a Payload jobs task that syncs pending videos', async () => {
    await clearPending()
    const api = getVideo(ctx.payload)
    const upload = await api.createUpload({ filename: 'a.mp4', req: await localReq(), size: 10 })
    ctx.fake.setStatus(uploaded(upload), 'ready')

    const tasks = ctx.payload.config.jobs?.tasks ?? []
    expect(tasks.map((t) => t.slug)).toContain('videoSyncPending')

    const jobs = ctx.payload.jobs as any
    await jobs.queue({ input: {}, overrideAccess: true, task: 'videoSyncPending' })
    await jobs.run({ overrideAccess: true })
    expect(await getDoc(upload.id)).toMatchObject({ readyToStream: true, status: 'ready' })
  })
})

describe.skipIf(!CAPABILITIES.adoptExisting)('adoptExisting', () => {
  it('creates documents for untracked provider assets, and is idempotent', async () => {
    await clearPending()
    const api = getVideo(ctx.payload)
    const tracked = await api.createUpload({ filename: 'tracked.mp4', req: await localReq(), size: 10 })
    // Two-step providers (Mux) only have an asset once the file arrives; the document learns it on sync.
    const trackedAssetId = uploaded(tracked)
    await api.sync(tracked.id)
    const existing = [
      ctx.fake.addAsset({ createdAt: '2025-01-01T00:00:00.000Z', title: 'Old intro' }),
      ctx.fake.addAsset({ createdAt: '2025-01-02T00:00:00.000Z', creator: 'team-a' }),
    ]

    const result = await api.adoptExisting()
    expect(result.created).toBe(2)
    expect(result.skipped).toBeGreaterThanOrEqual(1) // the tracked upload

    const adopted = await ctx.payload.find({
      collection: SLUG,
      overrideAccess: true,
      where: { assetId: { in: existing.map((v) => v.assetId) } },
    })
    expect(adopted.docs).toHaveLength(2)
    const intro = adopted.docs.find((d: any) => d.assetId === existing[0]!.assetId) as any
    expect(intro).toMatchObject({ provider: ctx.providerId, readyToStream: true, status: 'ready', title: 'Old intro' })
    const untitled = adopted.docs.find((d: any) => d.assetId === existing[1]!.assetId) as any
    expect(untitled.title).toBe(existing[1]!.assetId)

    // Second run: nothing new, and nothing deleted at the provider.
    expect((await api.adoptExisting()).created).toBe(0)
    expect(ctx.fake.hasAsset(trackedAssetId)).toBe(true)
    expect(existing.every((v) => ctx.fake.hasAsset(v.assetId))).toBe(true)
  })

  it('filters by creator', async () => {
    await clearPending()
    const api = getVideo(ctx.payload)
    ctx.fake.addAsset({ creator: 'team-b' })
    ctx.fake.addAsset({ creator: 'someone-else' })
    expect(await api.adoptExisting({ creator: 'team-b' })).toEqual({ created: 1, skipped: 0 })
  })
})
