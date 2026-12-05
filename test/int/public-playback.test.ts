import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
/**
 * @description Logged-out visitors watching videos with the plugin's default access (the videos
 * collection is only readable by logged-in users): videos embedded in a readable document are
 * populated with playback URLs, unless they're restricted. Video documents themselves stay
 * private.
 */
import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { videoBlock } from '../../src/blocks.js'
import { videoField } from '../../src/fields.js'
import { createVideoDoc, Posts, setupTestPayload, SLUG, Users } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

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
let denyPlayback = false

beforeAll(async () => {
	ctx = await setupTestPayload({
		configOverrides: { collections: [Users, Posts, Pages] },
		// No collection access: Payload's default, logged-in users only.
		pluginOptions: { access: { playback: () => !denyPlayback }, collection: {} },
	})
})

afterAll(async () => {
	await ctx?.cleanup()
})

type Embedded =
	| { id: number | string; playback?: { urls: null | { hls: string } } | null }
	| number
	| string

const urlsOf = (value: Embedded | undefined) =>
	value && typeof value === 'object' ? (value.playback?.urls ?? null) : 'not populated'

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
			data: { title: 'p', video: doc.id } as never,
			overrideAccess: true,
		})

		const local = (await ctx.payload.findByID({
			id: post.id,
			collection: 'posts',
			depth: 1,
			overrideAccess: false,
		})) as unknown as { video: Embedded }
		expect(urlsOf(local.video)).toMatchObject({ hls: expect.any(String) })

		const rest = (await (await ctx.api('GET', `/posts/${post.id}?depth=1`)).json()) as {
			video: Embedded
		}
		expect(urlsOf(rest.video)).toMatchObject({ hls: expect.any(String) })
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
			data: { title: 'p', video: doc.id } as never,
			overrideAccess: true,
		})

		const visitor = (await (await ctx.api('GET', `/posts/${post.id}?depth=1`)).json()) as {
			video: Record<string, unknown>
		}
		expect(visitor.video).toMatchObject({
			id: doc.id,
			playback: expect.any(Object),
			status: expect.any(String),
		})
		for (const field of ['meta', 'providerData', 'creator', 'uploadId', 'assetKey']) {
			expect(visitor.video).not.toHaveProperty(field)
		}

		const editor = (await (
			await ctx.api('GET', `/posts/${post.id}?depth=1`, { as: 'editor' })
		).json()) as { video: Record<string, unknown> }
		expect(editor.video).toMatchObject({ meta: { internal: 'secret' } })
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
			data: {
				content: lexicalWithVideo(d.doc.id),
				gallery: [a.doc.id, b.doc.id],
				layout: [{ blockType: 'video', video: c.doc.id }],
				title: 'page',
			} as never,
			overrideAccess: true,
		})
		const read = (await ctx.payload.findByID({
			id: page.id,
			collection: 'pages',
			depth: 1,
			overrideAccess: false,
		})) as unknown as {
			content: { root: { children: { fields: { video: Embedded } }[] } }
			gallery: Embedded[]
			layout: { video: Embedded }[]
		}
		expect(read.gallery.map(urlsOf)).toEqual([
			expect.objectContaining({ hls: expect.any(String) }),
			expect.objectContaining({ hls: expect.any(String) }),
		])
		expect(urlsOf(read.layout[0]!.video)).toMatchObject({ hls: expect.any(String) })
		expect(urlsOf(read.content.root.children[0]!.fields.video)).toMatchObject({
			hls: expect.any(String),
		})
	})

	it('still cannot list, read or fetch playback for video documents directly', async () => {
		const { doc } = await createVideoDoc(ctx)
		expect((await ctx.api('GET', `/${SLUG}/${doc.id}`)).status).toBe(403)
		expect(
			((await (await ctx.api('GET', `/${SLUG}`)).json()) as { docs?: unknown[] }).docs ?? [],
		).toHaveLength(0)
		expect((await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).status).toBe(404)
		await expect(
			ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: false }),
		).rejects.toThrow()
	})

	it('do not get restricted videos: signed playback', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const post = await ctx.payload.create({
			collection: 'posts',
			data: { title: 'signed', video: doc.id } as never,
			overrideAccess: true,
		})
		const read = (await ctx.payload.findByID({
			id: post.id,
			collection: 'posts',
			depth: 1,
			overrideAccess: false,
		})) as unknown as { video: Embedded }
		expect(urlsOf(read.video)).toBe('not populated')
	})

	it('do not get URLs that access.playback denies', async () => {
		const { doc } = await createVideoDoc(ctx)
		const post = await ctx.payload.create({
			collection: 'posts',
			data: { title: 'denied', video: doc.id } as never,
			overrideAccess: true,
		})
		denyPlayback = true
		try {
			const read = (await ctx.payload.findByID({
				id: post.id,
				collection: 'posts',
				depth: 1,
				overrideAccess: false,
			})) as unknown as { video: Embedded }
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
