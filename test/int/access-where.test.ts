/**
 * @description Owner-scoped access: collection access functions that return a where constraint (the common
 * "users only see their own videos" pattern) must be honoured by every plugin endpoint.
 */
import type { Access } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { assetOf, CAPABILITIES, pendingId, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json } from './_helpers.js'
import type { Doc, UploadResponse } from './_helpers.js'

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
					access: {
						create: ({ req }) => Boolean(req.user),
						delete: ownOrAdmin,
						read: ownOrAdmin,
						update: ownOrAdmin,
					},
				}),
			},
		},
	})
})

afterAll(async () => {
	await cleanup(ctx)
})

type Role = 'admin' | 'editor' | 'viewer'

const upload = async (as: Role) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as,
		body: { size: 10, title: `${as}'s video` },
	})
	expect(res.status).toBe(201)
	return json<UploadResponse>(res)
}

/**
 * @description The endpoints of a video the selected provider serves (sync first: two-step
 * providers, Mux, only record the asset id on the document then).
 */
const endpointsFor = (id: number | string): [string, string][] => [
	['POST', `/${SLUG}/${id}/sync`],
	['GET', `/${SLUG}/${id}/playback`],
	...(CAPABILITIES.captions === false
		? []
		: ([['GET', `/${SLUG}/${id}/captions`]] as [string, string][])),
	...(CAPABILITIES.downloads !== false && CAPABILITIES.downloads.managed === 'video'
		? ([['GET', `/${SLUG}/${id}/downloads`]] as [string, string][])
		: []),
]

const statusOf = async (method: string, path: string, as?: Role): Promise<number> => {
	const res = await ctx.api(method, path, { as })
	return res.status
}

describe('where-constraint (owner) access', () => {
	it('owners and admins can use every endpoint; others get 404 (no existence leak)', async () => {
		const own = await upload('editor')
		ctx.fake.setStatus(assetOf(ctx, own), 'ready')

		for (const [method, path] of endpointsFor(own.id)) {
			// Each status rides along with its endpoint and role so a failure names them.
			expect({
				as: 'owner',
				method,
				path,
				status: await statusOf(method, path, 'editor'),
			}).toStrictEqual({ as: 'owner', method, path, status: 200 })
			expect({
				as: 'admin',
				method,
				path,
				status: await statusOf(method, path, 'admin'),
			}).toStrictEqual({ as: 'admin', method, path, status: 200 })
			expect({
				as: 'other',
				method,
				path,
				status: await statusOf(method, path, 'viewer'),
			}).toStrictEqual({ as: 'other', method, path, status: 404 })
		}
		const download = await ctx.api('POST', `/${SLUG}/${own.id}/downloads`, {
			as: 'viewer',
			body: { type: 'default' },
		})
		expect(download.status).toBe(404)
		await expect(statusOf('DELETE', `/${SLUG}/${own.id}/captions/en`, 'viewer')).resolves.toBe(404)
	})

	it("cannot replace someone else's video", async () => {
		const own = await upload('editor')
		const res = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'viewer',
			body: { id: own.id, size: 10 },
		})
		expect(res.status).toBe(403)
		expect(ctx.fake.hasAsset(pendingId(own))).toBe(true)
		// The owner can.
		const replaced = await ctx.api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: { id: own.id, size: 10 },
		})
		expect(replaced.status).toBe(201)
	})

	it('REST reads only return own documents', async () => {
		const mine = await upload('viewer')
		const res = await ctx.api('GET', `/${SLUG}?limit=100`, { as: 'viewer' })
		const { docs } = await json<{ docs: Doc[] }>(res)
		expect(docs.map((d) => d.id)).toContain(mine.id)
		expect(new Set(docs.map((d) => d.creator)).size).toBe(1)
	})

	it('POST /sync-pending only touches documents the caller may update', async () => {
		const editors = await upload('editor')
		const viewers = await upload('viewer')
		ctx.fake.setStatus(assetOf(ctx, editors), 'ready')
		ctx.fake.setStatus(assetOf(ctx, viewers), 'ready')

		const res = await ctx.api('POST', `/${SLUG}/sync-pending?limit=500`, { as: 'viewer' })
		expect(res.status).toBe(200)
		const viewerDoc = await ctx.payload.findByID({
			id: viewers.id,
			collection: SLUG,
			overrideAccess: true,
		})
		const editorDoc = await ctx.payload.findByID({
			id: editors.id,
			collection: SLUG,
			overrideAccess: true,
		})
		expect(viewerDoc.status).toBe('ready')
		expect(editorDoc.status).toBe('waiting')

		// Anonymous callers are rejected outright.
		await expect(statusOf('POST', `/${SLUG}/sync-pending`)).resolves.toBe(403)
	})
})
