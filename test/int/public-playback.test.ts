import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
/**
 * @description Logged-out visitors watching videos with the plugin's default access (the videos
 * collection is only readable by logged-in users): videos embedded in a readable document are
 * populated with playback URLs, unless they're restricted. Video documents themselves stay
 * private.
 */
import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { videoBlock } from '../../src/blocks.js'
import { videoField } from '../../src/fields.js'
import { createVideoDoc, Posts, setupTestPayload, SLUG, Users } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, json } from './_helpers.js'

const Pages: CollectionConfig = {
	slug: 'pages',
	access: { read: () => true },
	fields: [
		{ name: 'title', type: 'text' },
		videoField({ name: 'gallery', hasMany: true }),
		{ name: 'layout', type: 'blocks', blocks: [videoBlock()] },
		{
			name: 'content',
			type: 'richText',
			editor: lexicalEditor({
				features: ({ defaultFeatures }) => [
					...defaultFeatures,
					BlocksFeature({ blocks: [videoBlock()] }),
				],
			}),
		},
	],
}

let ctx: TestContext
let denyPlayback: boolean

beforeAll(async () => {
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Pages] },
		// No collection access: Payload's default, logged-in users only.
		pluginOptions: { access: { playback: () => !denyPlayback }, collection: {} },
	})
})

beforeEach(() => {
	denyPlayback = false
})

afterAll(async () => {
	await cleanup(ctx)
})

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null

/**
 * @description The playback URLs of an embedded video: `'not populated'` when it is just an id,
 * null when it is populated without URLs.
 */
const urlsOf = (value: unknown) => {
	if (!isObject(value)) {
		return 'not populated'
	}
	if (!('playback' in value) || !isObject(value.playback) || !('urls' in value.playback)) {
		return null
	}
	return value.playback.urls ?? null
}

/** @description Walks `path` into a document read back without generated types. */
const at = (value: unknown, ...path: (number | string)[]): unknown => {
	let current = value
	for (const key of path) {
		if (!isObject(current) || !(key in current)) {
			throw new Error(`Expected ${path.join('.')} to be present`)
		}
		current = Reflect.get(current, key)
	}
	return current
}

/** @description A document's video as a logged-out visitor reads it over REST. */
const visitorVideo = async (path: string, as?: 'editor') => {
	const res = await ctx.api('GET', path, { as })
	const body = await json<{ video: unknown }>(res)
	return body.video
}

/** @description The video documents a logged-out visitor can list (none when the list is refused). */
const listedDocs = async (): Promise<unknown[]> => {
	const res = await ctx.api('GET', `/${SLUG}`)
	const body = await json<{ docs?: unknown[] }>(res)
	return body.docs ?? []
}

/** @description Reads a post through the Local API as a logged-out visitor. */
const readPostAsVisitor = async (id: number | string) =>
	ctx.payload.findByID({ id, collection: 'posts', depth: 1, overrideAccess: false })

/** @description `expect.any(String)`, typed as the asymmetric matcher it is rather than `any`. */
const anyString: unknown = expect.any(String)
const anyObject: unknown = expect.any(Object)
const withHls: unknown = expect.objectContaining({ hls: anyString })

const lexicalWithVideo = (id: number | string) => ({
	root: {
		children: [
			{
				fields: { blockName: '', blockType: 'video', id: 'b1', video: id },
				format: '',
				type: 'block',
				version: 2,
			},
		],
		direction: null,
		format: '',
		indent: 0,
		type: 'root',
		version: 1,
	},
})

describe('logged-out visitors and embedded videos', () => {
	it('watch a public video embedded in a readable document (Local API and REST)', async () => {
		const { doc } = await createVideoDoc(ctx)
		const post = await ctx.payload.create({
			collection: 'posts',
			data: untyped({ title: 'p', video: doc.id }),
			overrideAccess: true,
		})

		const local = await readPostAsVisitor(post.id)
		expect(urlsOf(local.video)).toMatchObject({ hls: anyString })

		const rest = await visitorVideo(`/posts/${post.id}?depth=1`)
		expect(urlsOf(rest)).toMatchObject({ hls: anyString })
	})

	it('get only the fields a player needs on embedded videos; readers with access get everything', async () => {
		const { doc } = await createVideoDoc(ctx)
		await ctx.payload.update({
			id: doc.id,
			collection: SLUG,
			data: { meta: { internal: 'secret' } },
			overrideAccess: true,
		})
		const post = await ctx.payload.create({
			collection: 'posts',
			data: untyped({ title: 'p', video: doc.id }),
			overrideAccess: true,
		})

		const visitor = await visitorVideo(`/posts/${post.id}?depth=1`)
		expect(visitor).toMatchObject({
			id: doc.id,
			playback: anyObject,
			status: anyString,
		})
		for (const field of ['meta', 'providerData', 'creator', 'uploadId', 'assetKey']) {
			expect(visitor).not.toHaveProperty(field)
		}

		const editor = await visitorVideo(`/posts/${post.id}?depth=1`, 'editor')
		expect(editor).toMatchObject({ meta: { internal: 'secret' } })
	})

	it('watch videos in hasMany fields, layout blocks and Lexical blocks', async () => {
		const [a, b, c, d] = await Promise.all([
			createVideoDoc(ctx),
			createVideoDoc(ctx),
			createVideoDoc(ctx),
			createVideoDoc(ctx),
		])
		const page = await ctx.payload.create({
			collection: 'pages',
			data: untyped({
				content: lexicalWithVideo(d.doc.id),
				gallery: [a.doc.id, b.doc.id],
				layout: [{ blockType: 'video', video: c.doc.id }],
				title: 'page',
			}),
			overrideAccess: true,
		})
		const read = await ctx.payload.findByID({
			id: page.id,
			collection: 'pages',
			depth: 1,
			overrideAccess: false,
		})
		const gallery = at(read, 'gallery')
		expect(Array.isArray(gallery)).toBe(true)
		expect([urlsOf(at(gallery, 0)), urlsOf(at(gallery, 1))]).toStrictEqual([withHls, withHls])
		expect(gallery).toHaveLength(2)
		expect(urlsOf(at(read, 'layout', 0, 'video'))).toMatchObject({ hls: anyString })
		expect(urlsOf(at(read, 'content', 'root', 'children', 0, 'fields', 'video'))).toMatchObject({
			hls: anyString,
		})
	})

	it('still cannot list, read or fetch playback for video documents directly', async () => {
		const { doc } = await createVideoDoc(ctx)
		const read = await ctx.api('GET', `/${SLUG}/${doc.id}`)
		expect(read.status).toBe(403)
		await expect(listedDocs()).resolves.toHaveLength(0)
		const playback = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
		expect(playback.status).toBe(404)
		await expect(
			ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: false }),
		).rejects.toThrow('You are not allowed to perform this action.')
	})

	it('do not get restricted videos: signed playback', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const post = await ctx.payload.create({
			collection: 'posts',
			data: untyped({ title: 'signed', video: doc.id }),
			overrideAccess: true,
		})
		const read = await readPostAsVisitor(post.id)
		expect(urlsOf(read.video)).toBe('not populated')
	})

	it('do not get URLs that access.playback denies', async () => {
		const { doc } = await createVideoDoc(ctx)
		const post = await ctx.payload.create({
			collection: 'posts',
			data: untyped({ title: 'denied', video: doc.id }),
			overrideAccess: true,
		})
		denyPlayback = true
		try {
			const read = await readPostAsVisitor(post.id)
			expect(urlsOf(read.video)).toBeNull()
		} finally {
			denyPlayback = false
		}
	})

	it('leave logged-in readers unchanged', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const res = await ctx.api('GET', `/${SLUG}/${doc.id}`, { as: 'viewer' })
		expect(res.status).toBe(200)
	})
})
