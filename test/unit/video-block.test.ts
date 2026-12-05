import type { Block, Config, Field } from 'payload'
import { describe, expect, it } from 'vitest'

import { videoBlock, videoBlockReferences } from '../../src/blocks.js'
import { resolveOptions } from '../../src/options.js'
import { videoPlugin } from '../../src/plugin.js'
import { VideoService } from '../../src/service.js'
import { StubProvider } from '../helpers/stubProvider.js'

const base = { providers: [new StubProvider()] }

/** @description Names of data fields, looking through presentational row/collapsible fields. */
const dataFields = (fields: Field[]): Field[] =>
	fields.flatMap((f) =>
		'name' in f ? [f] : 'fields' in f ? dataFields((f as { fields: Field[] }).fields) : [],
	)
const names = (block: Block) => dataFields(block.fields).map((f) => (f as { name: string }).name)

describe('videoBlock', () => {
	it('defines the video relationship, a caption and player settings', () => {
		const block = videoBlock()
		expect(block.slug).toBe('video')
		expect(block.interfaceName).toBe('VideoBlock')
		expect(names(block)).toEqual([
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
		const video = dataFields(block.fields)[0] as {
			relationTo: string
			required: boolean
			type: string
		}
		expect(video).toMatchObject({ type: 'relationship', relationTo: 'videos', required: true })
		expect(block.admin?.components?.Label).toEqual({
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
		const byName = Object.fromEntries(
			dataFields(block.fields).map((f) => [(f as { name: string }).name, f]),
		) as Record<string, { defaultValue?: unknown; relationTo?: string }>
		expect(byName.video!.relationTo).toBe('clips')
		expect(byName.autoplay!.defaultValue).toBe(true)
		expect(byName.muted!.defaultValue).toBe(true)
		expect(byName.loop!.defaultValue).toBe(true)
		expect(byName.controls!.defaultValue).toBe(false)
		expect(byName.aspectRatio!.defaultValue).toBe('portrait')
	})
})

describe('videoBlockReferences', () => {
	it('uses the shape of the installed Payload version', () => {
		// The root workspace runs Payload 4 (`blocks` takes slugs); scripts/test-payload3.sh runs Payload 3.
		const refs = videoBlockReferences('video', 'hero') as {
			blockReferences?: string[]
			blocks: unknown[]
		}
		if (refs.blockReferences) {
			expect(refs).toEqual({ blockReferences: ['video', 'hero'], blocks: [] })
		} else {
			expect(refs).toEqual({ blocks: ['video', 'hero'] })
		}
	})
})

describe('videoBlock plugin option', () => {
	const apply = (
		options: Partial<Parameters<typeof videoPlugin>[0]>,
		config: Partial<Config> = {},
	) => videoPlugin({ ...base, ...options })({ collections: [], ...config } as Config) as Config

	it('does not register a block by default', () => {
		expect(apply({}).blocks).toBeUndefined()
	})

	it('registers the block in config.blocks, keeping existing blocks', () => {
		const config = apply(
			{ collection: { slug: 'clips' }, videoBlock: { slug: 'clip' } },
			{ blocks: [{ slug: 'hero', fields: [] }] },
		)
		expect(config.blocks?.map((b) => b.slug)).toEqual(['hero', 'clip'])
		const video = dataFields(config.blocks![1]!.fields)[0] as { relationTo: string }
		expect(video.relationTo).toBe('clips')
	})

	it('rejects a slug that already exists', () => {
		expect(() => apply({ videoBlock: true }, { blocks: [{ slug: 'video', fields: [] }] })).toThrow(
			/already exists/,
		)
	})
})

describe('playback token lifetime', () => {
	const service = (playback: Parameters<typeof resolveOptions>[0]['playback'] = {}) =>
		new VideoService(resolveOptions({ ...base, playback }))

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
			/coverDuration/,
		)
		expect(() =>
			resolveOptions({ ...base, playback: { coverDuration: { marginSeconds: -1 } } }),
		).toThrow(/coverDuration/)
		expect(resolveOptions(base).playback.coverDuration).toEqual({ factor: 2, marginSeconds: 600 })
	})
})

describe('collection.access option', () => {
	const videos = (options: Partial<Parameters<typeof videoPlugin>[0]> = {}) =>
		(
			videoPlugin({ ...base, ...options })({ collections: [] } as unknown as Config) as Config
		).collections!.find((c) => c.slug === 'videos')!

	const args = (user: null | object, context: Record<string, unknown> = {}) =>
		({ req: { context, user } }) as never

	it("keeps Payload's default read access (logged-in users), plus embedded videos", async () => {
		const read = videos().access!.read!
		await expect(read(args({ id: 1 }))).resolves.toBe(true)
		await expect(read(args(null))).resolves.toBe(false)
		const embedded = await read(
			args(null, { 'payload-video-streaming:embedded:videos': new Set([7]) }),
		)
		expect(embedded).toMatchObject({ and: [{ id: { in: [7] } }, expect.anything()] })
	})

	it('passes access functions through to the collection', async () => {
		const read = () => ({ title: { equals: 'x' } })
		const update = () => false
		const collection = videos({ collection: { access: { read, update } } })
		await expect(collection.access!.read!(args(null))).resolves.toEqual({ title: { equals: 'x' } })
		expect(collection.access?.update).toBe(update)
		expect(
			videos({ collection: { access: { read, update } }, playback: { embedded: false } }).access
				?.read,
		).toBe(read)
		expect(videos({ playback: { embedded: false } }).access?.read).toBeUndefined()
	})

	it('runs before collection.override, which can still change it', () => {
		const collection = videos({
			collection: {
				access: { read: () => true },
				override: (c) => ({ ...c, access: { ...c.access, delete: () => false } }),
			},
		})
		expect(collection.access?.read).toBeTypeOf('function')
		expect(collection.access?.delete).toBeTypeOf('function')
	})
})
