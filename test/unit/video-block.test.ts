import type { AccessArgs, Block, CollectionConfig, Config, Field } from 'payload'
import { describe, expect, it } from 'vitest'

import { videoBlock, videoBlockReferences } from '../../src/blocks.js'
import { resolveOptions } from '../../src/options.js'
import { VideoService } from '../../src/service.js'
import type { VideoPluginOptions } from '../../src/types.js'
import { payloadMajorVersion } from '../../src/utils/version.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'
import { base, collection, pluginConfig } from './options-support.js'

type NamedField = Extract<Field, { name: string }>

/** @description Data fields, looking through presentational row/collapsible fields. */
const dataFields = (fields: Field[]): NamedField[] =>
	fields.flatMap((f): NamedField[] => {
		if ('name' in f) {
			return [f]
		}
		return 'fields' in f ? dataFields(f.fields) : []
	})
const names = (block: Block) => dataFields(block.fields).map((f) => f.name)

const applyBlock = (options: Partial<VideoPluginOptions>, config: Partial<Config> = {}) =>
	pluginConfig({ ...base, ...options }, { collections: [], ...config })

const service = (playback: Parameters<typeof resolveOptions>[0]['playback'] = {}) =>
	new VideoService(resolveOptions({ ...base, playback }))

const videos = (options: Partial<VideoPluginOptions> = {}): CollectionConfig =>
	collection(pluginConfig({ ...base, ...options }, { collections: [] }), 'videos')

const args = (user: null | object, context: Record<string, unknown> = {}) =>
	typed<AccessArgs>({ req: { context, user } })

const readAccess = (c: CollectionConfig) => defined(defined(c.access, 'access').read, 'access.read')

const payload3 = payloadMajorVersion() === 3

describe('videoBlock', () => {
	it('defines the video relationship, a caption and player settings', () => {
		const block = videoBlock()
		expect(block.slug).toBe('video')
		expect(block.interfaceName).toBe('VideoBlock')
		expect(names(block)).toStrictEqual([
			'video',
			'caption',
			'autoplay',
			'muted',
			'loop',
			'controls',
			'startTime',
			'aspectRatio',
			'defaultTextTrack',
		])
		const video = dataFields(block.fields)[0]
		expect(video).toMatchObject({ type: 'relationship', relationTo: 'videos', required: true })
		expect(block.admin?.components?.Label).toStrictEqual({
			clientProps: { collectionSlug: 'videos' },
			path: 'payload-video-streaming/client#VideoBlockLabel',
		})
	})

	it('applies the slug, collection, defaults and field adjustments', () => {
		const block = videoBlock({
			slug: 'heroVideo',
			collectionSlug: 'clips',
			defaults: {
				aspectRatio: 'portrait',
				autoplay: true,
				controls: false,
				loop: true,
				muted: true,
			},
			fields: (fields) => [...fields, { name: 'theme', type: 'text' }],
			interfaceName: 'HeroVideo',
		})
		expect(block.slug).toBe('heroVideo')
		expect(block.interfaceName).toBe('HeroVideo')
		expect(names(block).at(-1)).toBe('theme')
		const byName = new Map(dataFields(block.fields).map((f) => [f.name, f]))
		expect(byName.get('video')).toHaveProperty('relationTo', 'clips')
		expect(byName.get('autoplay')).toHaveProperty('defaultValue', true)
		expect(byName.get('muted')).toHaveProperty('defaultValue', true)
		expect(byName.get('loop')).toHaveProperty('defaultValue', true)
		expect(byName.get('controls')).toHaveProperty('defaultValue', false)
		expect(byName.get('aspectRatio')).toHaveProperty('defaultValue', 'portrait')
	})
})

describe('videoBlockReferences', () => {
	// The root workspace runs Payload 4 (`blocks` takes slugs); scripts/test-payload3.sh runs Payload 3.
	it.runIf(payload3)('uses blockReferences on Payload 3', () => {
		expect(videoBlockReferences('video', 'hero')).toStrictEqual({
			blockReferences: ['video', 'hero'],
			blocks: [],
		})
	})

	it.skipIf(payload3)('puts the slugs in blocks on Payload 4', () => {
		expect(videoBlockReferences('video', 'hero')).toStrictEqual({ blocks: ['video', 'hero'] })
	})
})

describe('videoBlock plugin option', () => {
	it('does not register a block by default', () => {
		expect(applyBlock({}).blocks).toBeUndefined()
	})

	it('registers the block in config.blocks, keeping existing blocks', () => {
		const config = applyBlock(
			{ collection: { slug: 'clips' }, videoBlock: { slug: 'clip' } },
			{ blocks: [{ slug: 'hero', fields: [] }] },
		)
		expect(config.blocks?.map((b) => b.slug)).toStrictEqual(['hero', 'clip'])
		const clip = defined(defined(config.blocks)[1])
		expect(dataFields(clip.fields)[0]).toHaveProperty('relationTo', 'clips')
	})

	it('rejects a slug that already exists', () => {
		expect(() =>
			applyBlock({ videoBlock: true }, { blocks: [{ slug: 'video', fields: [] }] }),
		).toThrow(/already exists/u)
	})
})

describe('playback token lifetime', () => {
	it('outlasts the video by default (duration × 2 + 10 minutes)', () => {
		expect(service().tokenLifetime({ duration: null })).toBe(3600)
		expect(service().tokenLifetime({ duration: 600 })).toBe(3600)
		expect(service().tokenLifetime({ duration: 3600 })).toBe(7800)
		expect(service().tokenLifetime({ duration: 1500.2 })).toBe(3601)
	})

	it('caps at 24 hours', () => {
		expect(service().tokenLifetime({ duration: 12 * 3600 })).toBe(86_400)
	})

	it('respects custom factors, margins and expiresIn', () => {
		expect(
			service({ coverDuration: { factor: 1, marginSeconds: 0 }, expiresIn: 60 }).tokenLifetime({
				duration: 90,
			}),
		).toBe(90)
		expect(
			service({ coverDuration: { marginSeconds: 0 }, expiresIn: 60 }).tokenLifetime({
				duration: 90,
			}),
		).toBe(180)
		expect(service({ expiresIn: 7200 }).tokenLifetime({ duration: 60 })).toBe(7200)
	})

	it('can be turned off', () => {
		expect(
			service({ coverDuration: false, expiresIn: 300 }).tokenLifetime({ duration: 3600 }),
		).toBe(300)
	})

	it('validates the option', () => {
		expect(() => resolveOptions({ ...base, playback: { coverDuration: { factor: 0.5 } } })).toThrow(
			/coverDuration/u,
		)
		expect(() =>
			resolveOptions({ ...base, playback: { coverDuration: { marginSeconds: -1 } } }),
		).toThrow(/coverDuration/u)
		expect(resolveOptions(base).playback.coverDuration).toStrictEqual({
			factor: 2,
			marginSeconds: 600,
		})
	})
})

const readTitleX = () => ({ title: { equals: 'x' } })
const noUpdate = () => false

describe('collection.access option', () => {
	it("keeps Payload's default read access (logged-in users), plus embedded videos", async () => {
		const readVideos = readAccess(videos())
		await expect(readVideos(args({ id: 1 }))).resolves.toBe(true)
		await expect(readVideos(args(null))).resolves.toBe(false)
		const embedded = await readVideos(
			args(null, { 'payload-video-streaming:embedded:videos': new Set([7]) }),
		)
		expect(embedded).toMatchObject({ and: [{ id: { in: [7] } }, expect.anything()] })
	})

	it('passes access functions through to the collection', async () => {
		const videosCollection = videos({
			collection: { access: { read: readTitleX, update: noUpdate } },
		})
		await expect(readAccess(videosCollection)(args(null))).resolves.toStrictEqual({
			title: { equals: 'x' },
		})
		expect(videosCollection.access?.update).toBe(noUpdate)
		expect(
			videos({
				collection: { access: { read: readTitleX, update: noUpdate } },
				playback: { embedded: false },
			}).access?.read,
		).toBe(readTitleX)
		expect(videos({ playback: { embedded: false } }).access?.read).toBeUndefined()
	})

	it('runs before collection.override, which can still change it', () => {
		const videosCollection = videos({
			collection: {
				access: { read: () => true },
				override: (c) => ({ ...c, access: { ...c.access, delete: () => false } }),
			},
		})
		expect(videosCollection.access?.read).toBeTypeOf('function')
		expect(videosCollection.access?.delete).toBeTypeOf('function')
	})
})
