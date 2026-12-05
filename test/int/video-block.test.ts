import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { RichText } from '@payloadcms/richtext-lexical/react'
import type { CollectionConfig } from 'payload'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { videoBlock, videoBlockReferences } from '../../src/blocks.js'
import { videoJSXConverters } from '../../src/frontend/converters.js'
import { blockPlayerOptions, getVideoSource, videoIframeSrc } from '../../src/frontend/source.js'
import { VideoBlock } from '../../src/frontend/Video.js'
import { createVideoDoc, Posts, setupTestPayload, Users } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'

/** @description Layout builder: the registered block by slug plus an inline copy with its own slug. */
const Pages: CollectionConfig = {
	slug: 'pages',
	access: { read: () => true },
	fields: [
		{ name: 'title', type: 'text' },
		{
			name: 'layout',
			type: 'blocks',
			...videoBlockReferences('video'),
		},
		{
			name: 'gallery',
			type: 'blocks',
			blocks: [videoBlock({ slug: 'galleryVideo', interfaceName: 'GalleryVideo' })],
		},
		{
			name: 'content',
			type: 'richText',
			editor: lexicalEditor({
				features: ({ defaultFeatures }) => [
					...defaultFeatures,
					BlocksFeature({ blocks: ['video'] as never }),
				],
			}),
		},
	],
}

const lexicalWithVideo = (video: number | string) => ({
	root: {
		type: 'root',
		children: [
			{
				type: 'paragraph',
				children: [
					{
						type: 'text',
						detail: 0,
						format: 0,
						mode: 'normal',
						style: '',
						text: 'Intro',
						version: 1,
					},
				],
				direction: null,
				format: '',
				indent: 0,
				textFormat: 0,
				version: 1,
			},
			{
				type: 'block',
				fields: { id: 'blk1', blockName: '', blockType: 'video', caption: 'In the text', video },
				format: '',
				version: 2,
			},
		],
		direction: null,
		format: '',
		indent: 0,
		version: 1,
	},
})

describe('video block in layout blocks and Lexical', () => {
	let ctx: TestContext
	let publicId: number | string
	let privateId: number | string

	beforeAll(async () => {
		ctx = await setupTestPayload({
			configOverrides: { collections: [Users, Posts, Pages] },
			pluginOptions: { playback: { expiresIn: 300 }, videoBlock: true },
			providerOptions: (fake) => fake.localSigningOptions(),
		})
		publicId = (
			await createVideoDoc(ctx, { duration: 90, height: 1080, title: 'Public', width: 1920 })
		).doc.id
		privateId = (
			await createVideoDoc(ctx, { duration: 3600, signedPlayback: true, title: 'Private' })
		).doc.id
	})

	afterAll(async () => {
		await ctx?.cleanup()
	})

	const createPage = async () =>
		ctx.payload.create({
			collection: 'pages' as never,
			data: {
				content: lexicalWithVideo(publicId),
				gallery: [{ blockType: 'galleryVideo', video: privateId }],
				layout: [
					{
						aspectRatio: 'portrait',
						autoplay: true,
						blockType: 'video',
						caption: 'Hero',
						muted: true,
						startTime: 4,
						video: publicId,
					},
				],
				title: 'Home',
			} as never,
			overrideAccess: true,
		})

	it('registers the block in config.blocks', () => {
		expect(ctx.payload.config.blocks?.map((b) => b.slug)).toContain('video')
	})

	it('stores player settings with their defaults', async () => {
		const page = (await createPage()) as unknown as {
			gallery: Record<string, unknown>[]
			layout: Record<string, unknown>[]
		}
		expect(page.layout[0]).toMatchObject({
			aspectRatio: 'portrait',
			autoplay: true,
			controls: true,
			loop: false,
			muted: true,
			startTime: 4,
		})
		expect(page.gallery[0]).toMatchObject({
			aspectRatio: 'auto',
			autoplay: false,
			controls: true,
			loop: false,
			muted: false,
		})
	})

	it('populates playback URLs inside layout blocks at depth 1', async () => {
		const { id } = await createPage()
		const page = (await ctx.payload.findByID({
			id,
			collection: 'pages' as never,
			depth: 1,
		})) as unknown as {
			gallery: { video: unknown }[]
			layout: Record<string, unknown>[]
		}
		const source = getVideoSource(page.layout[0]!.video)
		// The Bunny fake's library signs every video (token keys configured); the others sign per video here.
		const librarySigned = ctx.providerId === 'bunny'
		expect(source).toMatchObject({
			height: 1080,
			provider: ctx.providerId,
			ready: true,
			signed: librarySigned,
			title: 'Public',
			width: 1920,
		})
		expect((await fetch(source!.hls)).status).toBe(200)
		expect(blockPlayerOptions(page.layout[0])).toEqual({
			aspectRatio: '9 / 16',
			autoplay: true,
			controls: true,
			loop: false,
			muted: true,
			startTime: 4,
		})

		// Private video: signed on the server, and the token outlasts the video (duration × 2 + 10 min).
		const privateSource = getVideoSource(page.gallery[0]!.video)!
		expect(privateSource.signed).toBe(true)
		const lifetime = (Date.parse(privateSource.expiresAt!) - Date.now()) / 1000
		expect(lifetime).toBeGreaterThan(3600 * 2 + 500)
		expect(lifetime).toBeLessThanOrEqual(3600 * 2 + 600)
		expect((await fetch(privateSource.hls)).status).toBe(200)
	})

	it('returns only ids at depth 0, which the browser resolves later', async () => {
		const { id } = await createPage()
		const page = (await ctx.payload.findByID({
			id,
			collection: 'pages' as never,
			depth: 0,
		})) as unknown as { layout: { video: unknown }[] }
		expect(page.layout[0]!.video).toBe(publicId)
		expect(getVideoSource(page.layout[0]!.video)).toBeNull()
	})

	it('populates video blocks inside Lexical rich text', async () => {
		const { id } = await createPage()
		const page = (await ctx.payload.findByID({
			id,
			collection: 'pages' as never,
			depth: 1,
		})) as unknown as {
			content: { root: { children: { fields?: { video: unknown }; type: string }[] } }
		}
		const node = page.content.root.children.find((c) => c.type === 'block')!
		expect(getVideoSource(node.fields!.video)).toMatchObject({ ready: true, title: 'Public' })
	})

	it('serves the same data over REST', async () => {
		const { id } = await createPage()
		const res = await ctx.api('GET', `/pages/${id}?depth=1`)
		expect(res.status).toBe(200)
		const page = (await res.json()) as {
			gallery: { video: unknown }[]
			layout: { video: unknown }[]
		}
		expect(getVideoSource(page.layout[0]!.video)?.title).toBe('Public')
		expect(getVideoSource(page.gallery[0]!.video)?.signed).toBe(true)
	})

	it('renders layout blocks and rich text from real query results', async () => {
		const { id } = await createPage()
		const page = (await ctx.payload.findByID({
			id,
			collection: 'pages' as never,
			depth: 1,
		})) as unknown as {
			content: Parameters<typeof RichText>[0]['data']
			layout: unknown[]
		}
		const block = renderToStaticMarkup(createElement(VideoBlock, { block: page.layout[0] }))
		expect(block).toContain('<figcaption>Hero</figcaption>')
		const src = videoIframeSrc(
			getVideoSource((page.layout[0] as { video: unknown }).video)!,
			blockPlayerOptions(page.layout[0]),
		)
		expect(block).toContain(`src="${src.replaceAll('&', '&amp;')}"`)
		expect(block).toContain('aspect-ratio:9 / 16')

		const rich = renderToStaticMarkup(
			createElement(RichText, {
				converters: ({ defaultConverters }: { defaultConverters: Record<string, unknown> }) => ({
					...defaultConverters,
					blocks: { ...(defaultConverters.blocks as object), ...videoJSXConverters().blocks },
				}),
				data: page.content,
			} as never),
		)
		expect(rich).toContain('Intro')
		expect(rich).toContain('<figcaption>In the text</figcaption>')
		expect(rich).toContain('<iframe')
	})
})
