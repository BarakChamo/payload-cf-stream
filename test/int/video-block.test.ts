import type { CollectionConfig } from 'payload'

import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { RichText } from '@payloadcms/richtext-lexical/react'
import { generateKeyPairSync } from 'node:crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cfStreamBlockReferences, cfStreamVideoBlock } from '../../src/blocks.js'
import { decodeStreamToken } from '../../src/cloudflare/signing.js'
import { cfStreamJSXConverters } from '../../src/frontend/converters.js'
import { blockPlayerOptions, getStreamSource } from '../../src/frontend/source.js'
import { VideoBlock } from '../../src/frontend/StreamVideo.js'
import { Posts, setupTestPayload, type TestContext, Users } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'

/** Layout builder: the registered block by slug plus an inline copy with its own slug. */
const Pages: CollectionConfig = {
  slug: 'pages',
  access: { read: () => true },
  fields: [
    { name: 'title', type: 'text' },
    {
      name: 'layout',
      type: 'blocks',
      ...cfStreamBlockReferences('cfStreamVideo'),
    },
    { name: 'gallery', type: 'blocks', blocks: [cfStreamVideoBlock({ slug: 'galleryVideo', interfaceName: 'GalleryVideo' })] },
    {
      name: 'content',
      type: 'richText',
      editor: lexicalEditor({
        features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['cfStreamVideo'] as never })],
      }),
    },
  ],
}

const lexicalWithVideo = (video: number | string) => ({
  root: {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', detail: 0, format: 0, mode: 'normal', style: '', text: 'Intro', version: 1 }], direction: null, format: '', indent: 0, textFormat: 0, version: 1 },
      { type: 'block', fields: { id: 'blk1', blockName: '', blockType: 'cfStreamVideo', caption: 'In the text', video }, format: '', version: 2 },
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
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    ctx = await setupTestPayload({
      configOverrides: { collections: [Users, Posts, Pages] },
      pluginOptions: {
        playback: { expiresIn: 300 },
        signingKey: { keyId: 'test-key', pem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() },
        videoBlock: true,
      },
    })
    const make = async (data: Record<string, unknown>) => {
      const video = ctx.fake.addVideo({ requireSignedURLs: Boolean(data.requireSignedURLs) })
      const doc = await ctx.payload.create({
        collection: SLUG,
        context: { cfStreamSkipSync: true },
        data: { readyToStream: true, status: 'ready', streamUID: video.uid, ...data },
        overrideAccess: true,
      })
      return doc.id
    }
    publicId = await make({ duration: 90, height: 1080, title: 'Public', width: 1920 })
    privateId = await make({ duration: 3600, requireSignedURLs: true, title: 'Private' })
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  const createPage = () =>
    ctx.payload.create({
      collection: 'pages' as never,
      data: {
        content: lexicalWithVideo(publicId),
        gallery: [{ blockType: 'galleryVideo', video: privateId }],
        layout: [{ aspectRatio: 'portrait', autoplay: true, blockType: 'cfStreamVideo', caption: 'Hero', muted: true, startTime: 4, video: publicId }],
        title: 'Home',
      } as never,
      overrideAccess: true,
    })

  it('registers the block in config.blocks', () => {
    expect(ctx.payload.config.blocks?.map((b) => b.slug)).toContain('cfStreamVideo')
  })

  it('stores player settings with their defaults', async () => {
    const page = (await createPage()) as unknown as { gallery: Record<string, unknown>[]; layout: Record<string, unknown>[] }
    expect(page.layout[0]).toMatchObject({ aspectRatio: 'portrait', autoplay: true, controls: true, loop: false, muted: true, startTime: 4 })
    expect(page.gallery[0]).toMatchObject({ aspectRatio: 'auto', autoplay: false, controls: true, loop: false, muted: false })
  })

  it('populates playback URLs inside layout blocks at depth 1', async () => {
    const { id } = await createPage()
    const page = (await ctx.payload.findByID({ id, collection: 'pages' as never, depth: 1 })) as unknown as {
      gallery: { video: unknown }[]
      layout: Record<string, unknown>[]
    }
    const source = getStreamSource(page.layout[0]!.video)
    expect(source).toMatchObject({ height: 1080, ready: true, signed: false, title: 'Public', width: 1920 })
    expect(source!.hls).toMatch(/\/manifest\/video\.m3u8$/)
    expect(blockPlayerOptions(page.layout[0])).toEqual({
      aspectRatio: '9 / 16',
      autoplay: true,
      controls: true,
      loop: false,
      muted: true,
      startTime: 4,
    })

    // Private video: signed on the server, and the token outlasts the video (duration × 2 + 10 min).
    const privateSource = getStreamSource(page.gallery[0]!.video)!
    expect(privateSource.signed).toBe(true)
    const token = new URL(privateSource.hls).pathname.split('/').at(-3)!
    const { payload } = decodeStreamToken(token)
    const lifetime = (payload.exp as number) - Math.floor(Date.now() / 1000)
    expect(lifetime).toBeGreaterThan(3600 * 2 + 500)
    expect(lifetime).toBeLessThanOrEqual(3600 * 2 + 600)
  })

  it('returns only ids at depth 0, which the browser resolves later', async () => {
    const { id } = await createPage()
    const page = (await ctx.payload.findByID({ id, collection: 'pages' as never, depth: 0 })) as unknown as { layout: { video: unknown }[] }
    expect(page.layout[0]!.video).toBe(publicId)
    expect(getStreamSource(page.layout[0]!.video)).toBeNull()
  })

  it('populates video blocks inside Lexical rich text', async () => {
    const { id } = await createPage()
    const page = (await ctx.payload.findByID({ id, collection: 'pages' as never, depth: 1 })) as unknown as {
      content: { root: { children: { fields?: { video: unknown }; type: string }[] } }
    }
    const node = page.content.root.children.find((c) => c.type === 'block')!
    expect(getStreamSource(node.fields!.video)).toMatchObject({ ready: true, title: 'Public' })
  })

  it('serves the same data over REST', async () => {
    const { id } = await createPage()
    const res = await ctx.api('GET', `/pages/${id}?depth=1`)
    expect(res.status).toBe(200)
    const page = (await res.json()) as { gallery: { video: unknown }[]; layout: { video: unknown }[] }
    expect(getStreamSource(page.layout[0]!.video)?.title).toBe('Public')
    expect(getStreamSource(page.gallery[0]!.video)?.signed).toBe(true)
  })

  it('renders layout blocks and rich text from real query results', async () => {
    const { id } = await createPage()
    const page = (await ctx.payload.findByID({ id, collection: 'pages' as never, depth: 1 })) as unknown as {
      content: Parameters<typeof RichText>[0]['data']
      layout: unknown[]
    }
    const block = renderToStaticMarkup(createElement(VideoBlock, { block: page.layout[0] }))
    expect(block).toContain('<figcaption>Hero</figcaption>')
    expect(block).toMatch(/<iframe[^>]+src="[^"]+\/iframe\?autoplay=true&amp;muted=true&amp;startTime=4s"/)
    expect(block).toContain('aspect-ratio:9 / 16')

    const rich = renderToStaticMarkup(
      createElement(RichText, {
        converters: ({ defaultConverters }: { defaultConverters: Record<string, unknown> }) => ({
          ...defaultConverters,
          blocks: { ...(defaultConverters.blocks as object), ...cfStreamJSXConverters().blocks },
        }),
        data: page.content,
      } as never),
    )
    expect(rich).toContain('Intro')
    expect(rich).toContain('<figcaption>In the text</figcaption>')
    expect(rich).toContain('<iframe')
  })
})
