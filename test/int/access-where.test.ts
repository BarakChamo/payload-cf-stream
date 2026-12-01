/**
 * Owner-scoped access: collection access functions that return a where constraint (the common
 * "users only see their own videos" pattern) must be honoured by every plugin endpoint.
 */
import type { Access } from 'payload'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
let ctx: TestContext

const ownOrAdmin: Access = ({ req }) => {
  const user = req.user as { id: number | string; role?: string } | null
  if (!user) {
    return false
  }
  return user.role === 'admin' ? true : { creator: { equals: String(user.id) } }
}

beforeAll(async () => {
  ctx = await setupTestPayload({
    pluginOptions: {
      collection: {
        override: (collection) => ({
          ...collection,
          access: { create: ({ req }) => Boolean(req.user), delete: ownOrAdmin, read: ownOrAdmin, update: ownOrAdmin },
        }),
      },
    },
  })
})
afterAll(async () => {
  await ctx?.cleanup()
})

type Role = 'admin' | 'editor' | 'viewer'

const upload = async (as: Role) => {
  const res = await ctx.api('POST', `/${SLUG}/upload`, { as, body: { size: 10, title: `${as}'s video` } })
  expect(res.status).toBe(201)
  return (await res.json()) as { id: number | string; uid: string }
}

describe('where-constraint (owner) access', () => {
  it('owners and admins can use every endpoint; others get 404 (no existence leak)', async () => {
    const own = await upload('editor')
    ctx.fake.setState(own.uid, 'ready')

    const calls: [string, string][] = [
      ['GET', `/${SLUG}/${own.id}/playback`],
      ['POST', `/${SLUG}/${own.id}/sync`],
      ['GET', `/${SLUG}/${own.id}/captions`],
      ['GET', `/${SLUG}/${own.id}/downloads`],
    ]
    for (const [method, path] of calls) {
      expect((await ctx.api(method, path, { as: 'editor' })).status, `${method} ${path} as owner`).toBe(200)
      expect((await ctx.api(method, path, { as: 'admin' })).status, `${method} ${path} as admin`).toBe(200)
      expect((await ctx.api(method, path, { as: 'viewer' })).status, `${method} ${path} as other`).toBe(404)
    }
    expect((await ctx.api('POST', `/${SLUG}/${own.id}/downloads`, { as: 'viewer', body: { type: 'default' } })).status).toBe(404)
    expect((await ctx.api('DELETE', `/${SLUG}/${own.id}/captions/en`, { as: 'viewer' })).status).toBe(404)
  })

  it("cannot replace someone else's video", async () => {
    const own = await upload('editor')
    const res = await ctx.api('POST', `/${SLUG}/upload`, { as: 'viewer', body: { id: own.id, size: 10 } })
    expect(res.status).toBe(403)
    expect(ctx.fake.videos.get(own.uid)).toBeDefined()
    // The owner can.
    expect((await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body: { id: own.id, size: 10 } })).status).toBe(201)
  })

  it('REST reads only return own documents', async () => {
    const mine = await upload('viewer')
    const res = await ctx.api('GET', `/${SLUG}?limit=100`, { as: 'viewer' })
    const { docs } = (await res.json()) as { docs: { creator: string; id: number | string }[] }
    expect(docs.map((d) => d.id)).toContain(mine.id)
    expect(new Set(docs.map((d) => d.creator)).size).toBe(1)
  })

  it('POST /sync-pending only touches documents the caller may update', async () => {
    const editors = await upload('editor')
    const viewers = await upload('viewer')
    ctx.fake.setState(editors.uid, 'ready')
    ctx.fake.setState(viewers.uid, 'ready')

    const res = await ctx.api('POST', `/${SLUG}/sync-pending?limit=500`, { as: 'viewer' })
    expect(res.status).toBe(200)
    const viewerDoc = await ctx.payload.findByID({ id: viewers.id, collection: SLUG, overrideAccess: true })
    const editorDoc = await ctx.payload.findByID({ id: editors.id, collection: SLUG, overrideAccess: true })
    expect(viewerDoc.status).toBe('ready')
    expect(editorDoc.status).toBe('pendingupload')

    // Anonymous callers are rejected outright.
    expect((await ctx.api('POST', `/${SLUG}/sync-pending`)).status).toBe(403)
  })
})
