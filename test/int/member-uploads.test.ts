import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { SLUG } from '../helpers/payload.js'
/**
 * @description Site members uploading their own videos: ownership and moderation. Runs against any
 * provider's fake. Upload rules and the access helpers are in member-uploads-rules.test.ts, the
 * lifecycle hooks in member-uploads-hooks.test.ts.
 */
import { untyped } from '../helpers/typed.js'
import { asDoc, json, readDoc } from './_helpers.js'
import type { Doc, DocResponse } from './_helpers.js'
import {
	cleanupMemberSuite,
	ownerId,
	resetMemberSuite,
	setupMemberSuite,
	upload,
} from './_member-uploads.js'
import type { As, MemberSuite } from './_member-uploads.js'

let suite: MemberSuite

beforeAll(async () => {
	suite = await setupMemberSuite()
})

beforeEach(async () => {
	await resetMemberSuite(suite)
})

afterAll(async () => {
	await cleanupMemberSuite(suite)
})

const status = async (
	method: string,
	path: string,
	options: { as?: As; body?: object } = {},
): Promise<number> => {
	const res = await suite.ctx.api(method, path, options)
	return res.status
}

const ownerOf = async (id: number | string) => ownerId(await readDoc(suite.ctx, id))
const moderationOf = async (id: number | string) => {
	const doc = await readDoc(suite.ctx, id)
	return doc.moderation
}

describe('ownership', () => {
	it('records the uploader as owner', async () => {
		const { body, res } = await upload(suite.ctx, 'viewer')
		expect(res.status).toBe(201)
		await expect(ownerOf(body.id)).resolves.toBe(suite.ids.viewer)
	})

	it('ignores an owner sent by the client, on create and on update', async () => {
		const created = await suite.ctx.api('POST', `/${SLUG}`, {
			as: 'viewer',
			body: { owner: suite.ids.editor, title: 'forged' },
		})
		expect(created.status).toBe(201)
		const { doc } = await json<DocResponse>(created)
		await expect(ownerOf(doc.id)).resolves.toBe(suite.ids.viewer)

		const updated = await suite.ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'viewer',
			body: { owner: suite.ids.editor },
		})
		expect(updated.status).toBe(200)
		await expect(ownerOf(doc.id)).resolves.toBe(suite.ids.viewer)
	})

	it('lets server code without a user assign any owner', async () => {
		const doc = await suite.ctx.payload.create({
			collection: SLUG,
			data: untyped({ owner: suite.ids.editor, title: 'assigned' }),
			overrideAccess: true,
		})
		expect(ownerId(asDoc(doc))).toBe(suite.ids.editor)
	})

	it('lets members update and delete only their own videos (ownerOr)', async () => {
		const { body } = await upload(suite.ctx, 'viewer')
		const path = `/${SLUG}/${body.id}`
		await expect(
			status('PATCH', path, { as: 'editor', body: { title: 'not mine' } }),
		).resolves.toBe(403)
		await expect(status('PATCH', path, { as: 'viewer', body: { title: 'mine' } })).resolves.toBe(
			200,
		)
		await expect(
			status('PATCH', path, { as: 'admin', body: { title: 'admin edit' } }),
		).resolves.toBe(200)
		await expect(status('DELETE', path, { as: 'editor' })).resolves.not.toBe(200)
		await expect(status('DELETE', path, { as: 'viewer' })).resolves.toBe(200)
	})
})

describe('moderation', () => {
	it('holds member uploads for review and approves moderator uploads', async () => {
		const member = await upload(suite.ctx, 'viewer')
		const moderator = await upload(suite.ctx, 'admin')
		await expect(moderationOf(member.body.id)).resolves.toBe('pending')
		await expect(moderationOf(moderator.body.id)).resolves.toBe('approved')
	})

	it('ignores moderation changes from members', async () => {
		const { body } = await upload(suite.ctx, 'viewer')
		await expect(
			status('PATCH', `/${SLUG}/${body.id}`, { as: 'viewer', body: { moderation: 'approved' } }),
		).resolves.toBe(200)
		await expect(moderationOf(body.id)).resolves.toBe('pending')
		const forged = await suite.ctx.api('POST', `/${SLUG}`, {
			as: 'viewer',
			body: { moderation: 'approved', title: 'forged' },
		})
		const { doc } = await json<DocResponse>(forged)
		expect(doc.moderation).toBe('pending')
	})

	it('shows unapproved videos only to their owner and moderators (approvedOrOwner)', async () => {
		const { body } = await upload(suite.ctx, 'viewer')
		const read = async (as: As) => status('GET', `/${SLUG}/${body.id}`, { as })
		const list = async (as: As) => {
			const res = await suite.ctx.api('GET', `/${SLUG}?limit=100`, { as })
			const { docs } = await json<{ docs: { id: unknown }[] }>(res)
			return docs.map((d) => d.id)
		}

		await expect(read('viewer')).resolves.toBe(200)
		await expect(read('admin')).resolves.toBe(200)
		await expect(read('editor')).resolves.toBe(404)
		await expect(list('editor')).resolves.not.toContain(body.id)
		await expect(status('GET', `/${SLUG}/${body.id}/playback`, { as: 'editor' })).resolves.toBe(404)

		await expect(
			status('PATCH', `/${SLUG}/${body.id}`, { as: 'admin', body: { moderation: 'approved' } }),
		).resolves.toBe(200)
		await expect(read('editor')).resolves.toBe(200)
		await expect(list('editor')).resolves.toContain(body.id)
	})
})

describe('moderation and embedded videos', () => {
	it('keeps unapproved videos unwatchable where embedded, and shows approved ones', async () => {
		const { body } = await upload(suite.ctx, 'viewer')
		const post = await suite.ctx.payload.create({
			collection: 'posts',
			data: untyped({ title: 'embeds', video: body.id }),
			overrideAccess: true,
		})
		const read = async () => {
			const res = await suite.ctx.api('GET', `/posts/${post.id}?depth=1`, { as: 'editor' })
			const { video } = await json<{ video: Doc | number | string }>(res)
			return video
		}
		// Pending: only the id.
		await expect(read()).resolves.not.toBeTypeOf('object')
		await suite.ctx.payload.update({
			id: body.id,
			collection: SLUG,
			data: { moderation: 'approved' },
			overrideAccess: true,
		})
		const anyObject: unknown = expect.any(Object)
		await expect(read()).resolves.toMatchObject({ id: body.id, playback: anyObject })
	})
})
