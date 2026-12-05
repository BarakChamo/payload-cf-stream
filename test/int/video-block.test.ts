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
import { defined } from '../helpers/defined.js'
import { createVideoDoc, Posts, setupTestPayload, Users } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { untyped } from '../helpers/typed.js'
import { cleanup, json, fetchStatus } from './_helpers.js'

/** @description A video block as stored on a page. */
interface BlockRow extends Record<string, unknown> {
	video: unknown
}

/** @description A page of the test's `pages` collection (not in the generated types). */
interface Page {
	content: Parameters<typeof RichText>[0]['data']
	gallery: BlockRow[]
	id: number | string
	layout: BlockRow[]
}

const PAGES: never = untyped('pages')

/** @description Rich text converters with the video block added (as the README shows). */
const withVideoBlocks = ({ defaultConverters }: { defaultConverters: { blocks?: object } }) => ({
	...defaultConverters,
	blocks: { ...defaultConverters.blocks, ...videoJSXConverters().blocks },
})

/** @description A page's rich text, as far as the Lexical test reads it. */
interface LexicalContent {
	root: { children: { fields?: { video: unknown }; type: string }[] }
}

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
					BlocksFeature({ blocks: untyped(['video']) }),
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
		const publicVideo = await createVideoDoc(ctx, {
			duration: 90,
			height: 1080,
			title: 'Public',
			width: 1920,
		})
		publicId = publicVideo.doc.id
		const privateVideo = await createVideoDoc(ctx, {
			duration: 3600,
			signedPlayback: true,
			title: 'Private',
		})
		privateId = privateVideo.doc.id
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	const createPage = async (): Promise<Page> => {
		const created = await ctx.payload.create({
			collection: PAGES,
			data: untyped({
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
			}),
			overrideAccess: true,
		})
		const page: Page = untyped(created)
		return page
	}

	const findPage = async (id: number | string, depth: number): Promise<Page> => {
		const page: Page = untyped(await ctx.payload.findByID({ id, collection: PAGES, depth }))
		return page
	}

	it('registers the block in config.blocks', () => {
		expect(defined(ctx.payload.config.blocks, 'config.blocks').map((b) => b.slug)).toContain(
			'video',
		)
	})

	it('stores player settings with their defaults', async () => {
		const page = await createPage()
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
		const page = await findPage(id, 1)
		const layoutBlock = defined(page.layout[0], 'the layout block')
		const source = defined(getVideoSource(layoutBlock.video), 'the video source')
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
		await expect(fetchStatus(source.hls)).resolves.toBe(200)
		expect(blockPlayerOptions(layoutBlock)).toStrictEqual({
			aspectRatio: '9 / 16',
			autoplay: true,
			controls: true,
			loop: false,
			muted: true,
			startTime: 4,
		})

		// Private video: signed on the server, and the token outlasts the video (duration × 2 + 10 min).
		const galleryBlock = defined(page.gallery[0], 'the gallery block')
		const privateSource = defined(getVideoSource(galleryBlock.video), 'the private source')
		expect(privateSource.signed).toBe(true)
		const expiresAt = defined(privateSource.expiresAt, 'the expiry')
		const lifetime = (Date.parse(expiresAt) - Date.now()) / 1000
		expect(lifetime).toBeGreaterThan(3600 * 2 + 500)
		expect(lifetime).toBeLessThanOrEqual(3600 * 2 + 600)
		await expect(fetchStatus(privateSource.hls)).resolves.toBe(200)
	})

	it('returns only ids at depth 0, which the browser resolves later', async () => {
		const { id } = await createPage()
		const page = await findPage(id, 0)
		const layoutBlock = defined(page.layout[0], 'the layout block')
		expect(layoutBlock.video).toBe(publicId)
		expect(getVideoSource(layoutBlock.video)).toBeNull()
	})

	it('populates video blocks inside Lexical rich text', async () => {
		const { id } = await createPage()
		const page = await findPage(id, 1)
		const content: LexicalContent = page.content
		const node = defined(
			content.root.children.find((c) => c.type === 'block'),
			'the block node',
		)
		const fields = defined(node.fields, 'the block fields')
		expect(getVideoSource(fields.video)).toMatchObject({ ready: true, title: 'Public' })
	})

	it('serves the same data over REST', async () => {
		const { id } = await createPage()
		const res = await ctx.api('GET', `/pages/${id}?depth=1`)
		expect(res.status).toBe(200)
		const page = await json<Page>(res)
		const layoutBlock = defined(page.layout[0], 'the layout block')
		const galleryBlock = defined(page.gallery[0], 'the gallery block')
		expect(getVideoSource(layoutBlock.video)).toMatchObject({ title: 'Public' })
		expect(getVideoSource(galleryBlock.video)).toMatchObject({ signed: true })
	})

	it('renders layout blocks and rich text from real query results', async () => {
		const { id } = await createPage()
		const page = await findPage(id, 1)
		const layoutBlock = defined(page.layout[0], 'the layout block')
		const block = renderToStaticMarkup(createElement(VideoBlock, { block: layoutBlock }))
		expect(block).toContain('<figcaption>Hero</figcaption>')
		const src = videoIframeSrc(
			defined(getVideoSource(layoutBlock.video), 'the video source'),
			blockPlayerOptions(layoutBlock),
		)
		expect(block).toContain(`src="${src.replaceAll('&', '&amp;')}"`)
		expect(block).toContain('aspect-ratio:9 / 16')

		const rich = renderToStaticMarkup(
			// The converter types differ between Payload versions; the documented spread is what users write.
			createElement(RichText, untyped({ converters: withVideoBlocks, data: page.content })),
		)
		expect(rich).toContain('Intro')
		expect(rich).toContain('<figcaption>In the text</figcaption>')
		expect(rich).toContain('<iframe')
	})
})
