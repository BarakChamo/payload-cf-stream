import type { Access } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { anyOf, isApprovedVideo, isVideoOwner } from '../../src/access.js'
import { matchesAllowedType } from '../../src/service.js'
import { SLUG } from '../helpers/payload.js'
/**
 * @description Site members uploading their own videos: upload rules (size, type, custom
 * validation) and the access helpers. Runs against any provider's fake.
 */
import { untyped } from '../helpers/typed.js'
import {
	cleanupMemberSuite,
	MAX_SIZE,
	QUOTA,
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

const uploadStatus = async (as: As, body: object = {}): Promise<number> => {
	const { res } = await upload(suite.ctx, as, body)
	return res.status
}

const videoCount = async (): Promise<number> => {
	const { totalDocs } = await suite.ctx.payload.count({ collection: SLUG, overrideAccess: true })
	return totalDocs
}

/** @description Runs an access function for a request by `user`. */
const check = async (access: Access, user: null | object) => access(untyped({ req: { user } }))

const allow = () => true
const deny = () => false
const whereA = () => ({ a: { equals: 1 } })
const whereB = () => ({ b: { equals: 2 } })

describe('upload rules', () => {
	it('refuses files over maxFileSize (413)', async () => {
		const { body, res } = await upload(suite.ctx, 'viewer', { size: MAX_SIZE + 1 })
		expect(res.status).toBe(413)
		expect(body.errors?.[0]?.message).toContain('48.8 KB')
	})

	it('refuses types outside allowedTypes (415), matching MIME wildcards and extensions', async () => {
		await expect(
			uploadStatus('viewer', { filename: 'notes.txt', type: 'text/plain' }),
		).resolves.toBe(415)
		await expect(uploadStatus('viewer', { filename: 'unknown', type: undefined })).resolves.toBe(
			415,
		)
		await expect(uploadStatus('viewer', { filename: 'film.MKV', type: '' })).resolves.toBe(201)
		await expect(
			uploadStatus('viewer', { filename: 'clip.webm', type: 'video/webm' }),
		).resolves.toBe(201)
	})

	it('runs validate before creating anything (a per-user quota)', async () => {
		for (let i = 0; i < QUOTA; i += 1) {
			await expect(uploadStatus('viewer')).resolves.toBe(201)
		}
		const before = await videoCount()
		const { body, res } = await upload(suite.ctx, 'viewer')
		expect(res.status).toBe(400)
		expect(body.errors?.[0]?.message).toBe(`You can upload at most ${QUOTA} videos`)
		await expect(videoCount()).resolves.toBe(before)
		// Another member has their own quota.
		await expect(uploadStatus('editor')).resolves.toBe(201)
	})

	it('applies validate to imports too', async () => {
		for (let i = 0; i < QUOTA; i += 1) {
			await upload(suite.ctx, 'viewer')
		}
		const res = await suite.ctx.api('POST', `/${SLUG}/import`, {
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

describe('access helpers', () => {
	it('combines results with anyOf', async () => {
		await expect(check(anyOf(deny, allow), null)).resolves.toBe(true)
		await expect(check(anyOf(deny, deny), null)).resolves.toBe(false)
		await expect(check(anyOf(whereA, deny), null)).resolves.toStrictEqual({ a: { equals: 1 } })
		await expect(check(anyOf(whereA, whereB), null)).resolves.toStrictEqual({
			or: [{ a: { equals: 1 } }, { b: { equals: 2 } }],
		})
	})

	it('scopes isVideoOwner to the owner collection', async () => {
		const user = { collection: 'users', id: 7 }
		await expect(check(isVideoOwner(), null)).resolves.toBe(false)
		await expect(check(isVideoOwner(), user)).resolves.toStrictEqual({ owner: { equals: 7 } })
		await expect(check(isVideoOwner({ collection: 'members' }), user)).resolves.toBe(false)
		await expect(check(isVideoOwner({ field: 'uploader' }), { id: 7 })).resolves.toStrictEqual({
			uploader: { equals: 7 },
		})
		await expect(check(isApprovedVideo(), null)).resolves.toStrictEqual({
			moderation: { equals: 'approved' },
		})
	})
})
