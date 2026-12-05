/**
 * @description Site members uploading their own videos: ownership, moderation, upload rules (size, type, custom
 * validation), the access helpers, and the lifecycle hooks. Runs against any provider's fake.
 */
import type { Access } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { anyOf, approvedOrOwner, isApprovedVideo, isVideoOwner, ownerOr } from '../../src/access.js'
import { matchesAllowedType } from '../../src/service.js'
import type { VideoStatusChangeArgs } from '../../src/types.js'
import { getDoc, setupTestPayload, SLUG, waitFor } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

const isAdmin: Access = ({ req }) => (req.user as null | { role?: string })?.role === 'admin'
const loggedIn: Access = ({ req }) => Boolean(req.user)
const MAX_SIZE = 50_000
const QUOTA = 3

let ctx: TestContext
const calls: { hook: string; previous: null | string; status: string }[] = []
let failHooks = false
const ids: Record<'admin' | 'editor' | 'viewer', number | string> = {} as never

let renameOnReady = false
const record = (hook: string) => async (args: VideoStatusChangeArgs) => {
	calls.push({ hook, previous: args.previousStatus, status: args.status })
	if (renameOnReady && hook === 'onReady') {
		await args.req.payload.update({
			id: args.doc.id,
			collection: SLUG,
			data: { title: 'Renamed by onReady' },
			overrideAccess: true,
			req: args.req,
		})
	}
	if (failHooks) {
		throw new Error(`${hook} failed on purpose`)
	}
}

beforeAll(async () => {
	ctx = await setupTestPayload({
		pluginOptions: {
			collection: {
				access: {
					create: loggedIn,
					delete: ownerOr(isAdmin),
					read: approvedOrOwner({ or: isAdmin }),
					update: ownerOr(isAdmin),
				},
			},
			hooks: {
				afterStatusChange: record('afterStatusChange'),
				onError: record('onError'),
				onReady: record('onReady'),
			},
			moderation: {
				canModerate: ({ req }) => (req.user as null | { role?: string })?.role === 'admin',
			},
			ownership: true,
			upload: {
				allowedTypes: ['video/*', '.mkv'],
				maxFileSize: MAX_SIZE,
				validate: async ({ req }) => {
					if (!req.user) {
						return true
					}
					const { totalDocs } = await req.payload.count({
						collection: SLUG,
						overrideAccess: true,
						req,
						where: { owner: { equals: req.user.id } },
					})
					return totalDocs < QUOTA || `You can upload at most ${QUOTA} videos`
				},
			},
		},
	})
	for (const role of ['admin', 'editor', 'viewer'] as const) {
		const { docs } = await ctx.payload.find({
			collection: 'users',
			overrideAccess: true,
			where: { role: { equals: role } },
		})
		ids[role] = docs[0]!.id
	}
})

afterAll(async () => {
	await ctx?.cleanup()
})
beforeEach(async () => {
	calls.length = 0
	failHooks = false
	await ctx.payload.delete({
		collection: SLUG,
		overrideAccess: true,
		where: { id: { exists: true } },
	})
})

type As = 'admin' | 'editor' | 'viewer'

const upload = async (as: As, body: object = {}) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as,
		body: { filename: 'clip.mp4', size: 1000, type: 'video/mp4', ...body },
	})
	return {
		body: (await res.json()) as {
			errors?: { message: string }[]
			id: number | string
			upload: { ref: { assetId?: string; uploadId?: string } }
		},
		res,
	}
}

const ownerId = (doc: Record<string, unknown>) => {
	const owner = doc.owner as { id?: number | string } | number | string | null
	return owner && typeof owner === 'object' ? owner.id : owner
}

describe('ownership', () => {
	it('records the uploader as owner', async () => {
		const { body, res } = await upload('viewer')
		expect(res.status).toBe(201)
		expect(ownerId(await getDoc(ctx, body.id))).toBe(ids.viewer)
	})

	it('ignores an owner sent by the client, on create and on update', async () => {
		const created = await ctx.api('POST', `/${SLUG}`, {
			as: 'viewer',
			body: { owner: ids.editor, title: 'forged' },
		})
		expect(created.status).toBe(201)
		const { doc } = (await created.json()) as { doc: { id: number | string } }
		expect(ownerId(await getDoc(ctx, doc.id))).toBe(ids.viewer)

		const updated = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'viewer',
			body: { owner: ids.editor },
		})
		expect(updated.status).toBe(200)
		expect(ownerId(await getDoc(ctx, doc.id))).toBe(ids.viewer)
	})

	it('lets server code without a user assign any owner', async () => {
		const doc = await ctx.payload.create({
			collection: SLUG,
			data: { owner: ids.editor, title: 'assigned' } as never,
			overrideAccess: true,
		})
		expect(ownerId(doc as never)).toBe(ids.editor)
	})

	it('lets members update and delete only their own videos (ownerOr)', async () => {
		const { body } = await upload('viewer')
		expect(
			(await ctx.api('PATCH', `/${SLUG}/${body.id}`, { as: 'editor', body: { title: 'not mine' } }))
				.status,
		).toBe(403)
		expect(
			(await ctx.api('PATCH', `/${SLUG}/${body.id}`, { as: 'viewer', body: { title: 'mine' } }))
				.status,
		).toBe(200)
		expect(
			(
				await ctx.api('PATCH', `/${SLUG}/${body.id}`, {
					as: 'admin',
					body: { title: 'admin edit' },
				})
			).status,
		).toBe(200)
		expect((await ctx.api('DELETE', `/${SLUG}/${body.id}`, { as: 'editor' })).status).not.toBe(200)
		expect((await ctx.api('DELETE', `/${SLUG}/${body.id}`, { as: 'viewer' })).status).toBe(200)
	})
})

describe('moderation', () => {
	it('holds member uploads for review and approves moderator uploads', async () => {
		const member = await upload('viewer')
		const moderator = await upload('admin')
		expect((await getDoc(ctx, member.body.id)).moderation).toBe('pending')
		expect((await getDoc(ctx, moderator.body.id)).moderation).toBe('approved')
	})

	it('ignores moderation changes from members', async () => {
		const { body } = await upload('viewer')
		expect(
			(
				await ctx.api('PATCH', `/${SLUG}/${body.id}`, {
					as: 'viewer',
					body: { moderation: 'approved' },
				})
			).status,
		).toBe(200)
		expect((await getDoc(ctx, body.id)).moderation).toBe('pending')
		const forged = await ctx.api('POST', `/${SLUG}`, {
			as: 'viewer',
			body: { moderation: 'approved', title: 'forged' },
		})
		expect(((await forged.json()) as { doc: { moderation: string } }).doc.moderation).toBe(
			'pending',
		)
	})

	it('shows unapproved videos only to their owner and moderators (approvedOrOwner)', async () => {
		const { body } = await upload('viewer')
		const read = async (as: As) => ctx.api('GET', `/${SLUG}/${body.id}`, { as })
		const list = async (as: As) =>
			(
				(await (await ctx.api('GET', `/${SLUG}?limit=100`, { as })).json()) as {
					docs: { id: unknown }[]
				}
			).docs.map((d) => d.id)

		expect((await read('viewer')).status).toBe(200)
		expect((await read('admin')).status).toBe(200)
		expect((await read('editor')).status).toBe(404)
		await expect(list('editor')).resolves.not.toContain(body.id)
		expect((await ctx.api('GET', `/${SLUG}/${body.id}/playback`, { as: 'editor' })).status).toBe(
			404,
		)

		expect(
			(
				await ctx.api('PATCH', `/${SLUG}/${body.id}`, {
					as: 'admin',
					body: { moderation: 'approved' },
				})
			).status,
		).toBe(200)
		expect((await read('editor')).status).toBe(200)
		await expect(list('editor')).resolves.toContain(body.id)
	})
})

describe('moderation and embedded videos', () => {
	it('keeps unapproved videos unwatchable where embedded, and shows approved ones', async () => {
		const { body } = await upload('viewer')
		const post = await ctx.payload.create({
			collection: 'posts',
			data: { title: 'embeds', video: body.id } as never,
			overrideAccess: true,
		})
		const read = async () => {
			const res = await ctx.api('GET', `/posts/${post.id}?depth=1`, { as: 'editor' })
			return ((await res.json()) as { video: unknown }).video
		}
		expect(await read()).not.toBeTypeOf('object') // Pending: only the id
		await ctx.payload.update({
			id: body.id,
			collection: SLUG,
			data: { moderation: 'approved' } as never,
			overrideAccess: true,
		})
		await expect(read()).resolves.toMatchObject({ id: body.id, playback: expect.any(Object) })
	})
})

describe('upload rules', () => {
	it('refuses files over maxFileSize (413)', async () => {
		const { body, res } = await upload('viewer', { size: MAX_SIZE + 1 })
		expect(res.status).toBe(413)
		expect(body.errors?.[0]?.message).toContain('48.8 KB')
	})

	it('refuses types outside allowedTypes (415), matching MIME wildcards and extensions', async () => {
		expect((await upload('viewer', { filename: 'notes.txt', type: 'text/plain' })).res.status).toBe(
			415,
		)
		expect((await upload('viewer', { filename: 'unknown', type: undefined })).res.status).toBe(415)
		expect((await upload('viewer', { filename: 'film.MKV', type: '' })).res.status).toBe(201)
		expect((await upload('viewer', { filename: 'clip.webm', type: 'video/webm' })).res.status).toBe(
			201,
		)
	})

	it('runs validate before creating anything (a per-user quota)', async () => {
		for (let i = 0; i < QUOTA; i++) {
			expect((await upload('viewer')).res.status).toBe(201)
		}
		const before = await ctx.payload.count({ collection: SLUG, overrideAccess: true })
		const { body, res } = await upload('viewer')
		expect(res.status).toBe(400)
		expect(body.errors?.[0]?.message).toBe(`You can upload at most ${QUOTA} videos`)
		expect((await ctx.payload.count({ collection: SLUG, overrideAccess: true })).totalDocs).toBe(
			before.totalDocs,
		)
		// Another member has their own quota.
		expect((await upload('editor')).res.status).toBe(201)
	})

	it('applies validate to imports too', async () => {
		for (let i = 0; i < QUOTA; i++) {
			await upload('viewer')
		}
		const res = await ctx.api('POST', `/${SLUG}/import`, {
			as: 'viewer',
			body: { url: 'https://example.com/video.mp4' },
		})
		expect(res.status).toBe(400)
	})

	it('matches allowed types', () => {
		expect(matchesAllowedType(['video/*'], { type: 'video/quicktime' })).toBe(true)
		expect(matchesAllowedType(['video/mp4'], { type: 'video/mp4; codecs="avc1"' })).toBe(true)
		expect(matchesAllowedType(['video/mp4'], { type: 'video/webm' })).toBe(false)
		expect(matchesAllowedType(['.mov'], { filename: 'A.MOV' })).toBe(true)
		expect(matchesAllowedType(['.mov'], {})).toBe(false)
	})
})

describe('lifecycle hooks', () => {
	const settle = async (
		id: number | string,
		ref: { assetId?: string; uploadId?: string },
		status: 'error' | 'ready',
	) => {
		const { assetId } = ctx.fake.simulateUpload(ref)
		ctx.fake.setStatus(
			assetId,
			status,
			status === 'error' ? { code: 'ERR_TEST', message: 'broken' } : undefined,
		)
		await ctx.api('POST', `/${SLUG}/${id}/sync`, { as: 'admin' })
		return waitFor(async () => {
			const doc = await getDoc(ctx, id)
			if (doc.status !== status) {
				throw new Error(`still ${String(doc.status)}`)
			}
			return doc
		})
	}

	it('calls afterStatusChange for every change and onReady once', async () => {
		const { body } = await upload('admin')
		await settle(body.id, body.upload.ref, 'ready')
		await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'admin' }) // No change: no hooks
		expect(calls.filter((c) => c.hook === 'afterStatusChange')[0]).toEqual({
			hook: 'afterStatusChange',
			previous: null,
			status: 'waiting',
		})
		expect(calls.at(-2)).toMatchObject({ hook: 'afterStatusChange', status: 'ready' })
		expect(calls.filter((c) => c.hook === 'onReady')).toEqual([
			{ hook: 'onReady', previous: calls.at(-2)!.previous, status: 'ready' },
		])
		expect(calls.some((c) => c.hook === 'onError')).toBe(false)
	})

	it('calls onError when processing fails', async () => {
		const { body } = await upload('admin')
		const doc = await settle(body.id, body.upload.ref, 'error')
		expect(doc.error).toMatchObject({ code: 'ERR_TEST' })
		expect(calls.filter((c) => c.hook === 'onError')).toHaveLength(1)
		expect(calls.some((c) => c.hook === 'onReady')).toBe(false)
	})

	it("pushes the hooks' own edits to the provider", async () => {
		renameOnReady = true
		try {
			const { body } = await upload('admin')
			const doc = await settle(body.id, body.upload.ref, 'ready')
			expect(doc.title).toBe('Renamed by onReady')
			expect((await ctx.provider.getAsset({ assetId: doc.assetId! }))!.title).toBe(
				'Renamed by onReady',
			)
		} finally {
			renameOnReady = false
		}
	})

	it('logs hook errors without failing the change', async () => {
		failHooks = true
		const { body, res } = await upload('admin')
		expect(res.status).toBe(201)
		const doc = await settle(body.id, body.upload.ref, 'ready')
		expect(doc.status).toBe('ready')
		expect(calls.some((c) => c.hook === 'onReady')).toBe(true)
	})
})

describe('access helpers', () => {
	const args = (user: null | object) => ({ req: { user } }) as never

	it('combines results with anyOf', async () => {
		await expect(
			anyOf(
				() => false,
				() => true,
			)(args(null)),
		).resolves.toBe(true)
		await expect(
			anyOf(
				() => false,
				() => false,
			)(args(null)),
		).resolves.toBe(false)
		await expect(
			anyOf(
				() => ({ a: { equals: 1 } }),
				() => false,
			)(args(null)),
		).resolves.toEqual({ a: { equals: 1 } })
		await expect(
			anyOf(
				() => ({ a: { equals: 1 } }),
				() => ({ b: { equals: 2 } }),
			)(args(null)),
		).resolves.toEqual({
			or: [{ a: { equals: 1 } }, { b: { equals: 2 } }],
		})
	})

	it('scopes isVideoOwner to the owner collection', async () => {
		await expect(Promise.resolve(isVideoOwner()(args(null)))).resolves.toBe(false)
		await expect(
			Promise.resolve(isVideoOwner()(args({ collection: 'users', id: 7 }))),
		).resolves.toEqual({
			owner: { equals: 7 },
		})
		await expect(
			Promise.resolve(
				isVideoOwner({ collection: 'members' })(args({ collection: 'users', id: 7 })),
			),
		).resolves.toBe(false)
		await expect(
			Promise.resolve(isVideoOwner({ field: 'uploader' })(args({ id: 7 }))),
		).resolves.toEqual({
			uploader: { equals: 7 },
		})
		await expect(Promise.resolve(isApprovedVideo()(args(null)))).resolves.toEqual({
			moderation: { equals: 'approved' },
		})
	})
})
