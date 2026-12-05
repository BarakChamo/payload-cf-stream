import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import { videoField } from '../../src/fields.js'
import { DEFAULT_COLLECTION_SLUG, resolveOptions } from '../../src/options.js'
import { videoPlugin } from '../../src/plugin.js'
import { StubProvider } from '../helpers/stubProvider.js'

const base = { providers: [new StubProvider()] }

describe('resolveOptions', () => {
	it('fills sensible defaults', () => {
		const o = resolveOptions(base)
		expect(o).toMatchObject({
			collectionSlug: DEFAULT_COLLECTION_SLUG,
			deleteFromProvider: true,
			playback: {
				coverDuration: { factor: 2, marginSeconds: 600 },
				expiresIn: 3600,
				maxTokenTtlSeconds: 86_400,
				populateOnRead: true,
			},
			upload: { signedPlayback: false },
		})
		expect(DEFAULT_COLLECTION_SLUG).toBe('videos')
	})

	it('requires providers unless disabled', () => {
		expect(() => resolveOptions({ providers: [] })).toThrow(
			/`providers` is required.*cloudflareStream/,
		)
		expect(() => resolveOptions({} as never)).toThrow(/`providers` is required/)
		expect(() => resolveOptions({ disabled: true, providers: [] })).not.toThrow()
		expect(() => resolveOptions({ providers: 'cloudflare' as never })).toThrow(/must be an array/)
	})

	it('validates providers, their ids and defaultProvider', () => {
		expect(() => resolveOptions({ providers: [new StubProvider(), new StubProvider()] })).toThrow(
			/two providers use the id "stub"/,
		)
		expect(() =>
			resolveOptions({ defaultProvider: 'mux', providers: [new StubProvider()] }),
		).toThrow(/`defaultProvider` is "mux", but no provider with that id is configured \("stub"\)/)
		expect(() =>
			resolveOptions({
				defaultProvider: 'b',
				providers: [new StubProvider({ id: 'a' }), new StubProvider({ id: 'b' })],
			}),
		).not.toThrow()
		expect(() => resolveOptions({ providers: [null as never] })).toThrow(/must be a provider/)
	})

	it('caps the token lifetime at the strictest provider', () => {
		const strict = Object.assign(new StubProvider({ id: 'strict' }), { maxTokenTtlSeconds: 600 })
		const o = resolveOptions({ providers: [new StubProvider(), strict] })
		expect(o.playback).toMatchObject({ expiresIn: 600, maxTokenTtlSeconds: 600 })
		expect(() => resolveOptions({ playback: { expiresIn: 601 }, providers: [strict] })).toThrow(
			/between 1 and 600 seconds/,
		)
	})

	it.each([
		[{ collection: { slug: 'bad slug!' } }, /slug/],
		[{ playback: { expiresIn: 90_000 } }, /expiresIn/],
		[{ playback: { expiresIn: 0 } }, /expiresIn/],
		[{ upload: { thumbnailTime: -1 } }, /thumbnailTime/],
		[{ playback: { coverDuration: { factor: 0.5 } } }, /coverDuration/],
		[{ playback: { coverDuration: { marginSeconds: -1 } } }, /coverDuration/],
		[{ syncPendingTask: { batchSize: 0 } }, /batchSize/],
		[{ syncPendingTask: { batchSize: 1.5 } }, /batchSize/],
		[{ syncPendingTask: { cron: 'every minute' } }, /cron/],
		[{ syncPendingTask: { cron: '* * *' } }, /cron/],
	])('rejects invalid option %#', (extra, error) => {
		expect(() => resolveOptions({ ...base, ...(extra as object) })).toThrow(error)
	})

	it('resolves the sync-pending task option', () => {
		expect(resolveOptions(base).syncPendingTask).toBeUndefined()
		// Task only (queue/run it yourself)
		expect(resolveOptions({ ...base, syncPendingTask: true }).syncPendingTask).toEqual({
			autoRun: false,
			batchSize: 50,
			cron: undefined,
			queue: 'videos',
			schedule: undefined,
			slug: 'videoSyncPending',
		})
		// Cron shorthand → schedule + autoRun on the plugin's queue
		expect(
			resolveOptions({ ...base, syncPendingTask: { cron: ' */5 * * * * ' } }).syncPendingTask,
		).toMatchObject({
			autoRun: true,
			cron: '*/5 * * * *',
			queue: 'videos',
			schedule: [{ cron: '*/5 * * * *', queue: 'videos' }],
		})
		expect(
			resolveOptions({
				...base,
				syncPendingTask: { autoRun: false, cron: '0 * * * * *', queue: 'video' },
			}).syncPendingTask,
		).toMatchObject({ autoRun: false, schedule: [{ cron: '0 * * * * *', queue: 'video' }] })
		// Full schedule wins
		const schedule = [{ cron: '*/5 * * * *', queue: 'default' }]
		expect(
			resolveOptions({
				...base,
				syncPendingTask: { batchSize: 5, cron: '* * * * *', schedule, slug: 'mySync' },
			}).syncPendingTask,
		).toMatchObject({ batchSize: 5, schedule, slug: 'mySync' })
	})
})

describe('videoPlugin jobs wiring', () => {
	const apply = (
		options: Partial<Parameters<typeof videoPlugin>[0]>,
		config: Partial<Config> = {},
	): Config =>
		videoPlugin({ ...base, ...options })({ collections: [], ...config } as Config) as Config
	const tasksOf = (c: Config) => (c.jobs?.tasks ?? []).map((t) => t.slug)

	it('adds no task by default', () => {
		expect(tasksOf(apply({}))).toEqual([])
	})

	it('registers the task, schedule and an autoRun entry from `cron`, keeping existing jobs config', () => {
		const existingTask = { handler: () => ({ output: {} }), slug: 'mine' }
		const config = apply(
			{ syncPendingTask: { cron: '*/2 * * * *' } },
			{
				jobs: {
					autoRun: [{ cron: '0 * * * *', queue: 'default' }],
					tasks: [existingTask as never],
				},
			},
		)
		expect(tasksOf(config)).toEqual(['mine', 'videoSyncPending'])
		const task = config.jobs!.tasks!.find((t) => t.slug === 'videoSyncPending')!
		expect(task.schedule).toEqual([{ cron: '*/2 * * * *', queue: 'videos' }])
		expect(config.jobs!.autoRun).toEqual([
			{ cron: '0 * * * *', queue: 'default' },
			{ cron: '*/2 * * * *', queue: 'videos' },
		])
	})

	it('extends an autoRun function and respects autoRun: false', async () => {
		const fnConfig = apply(
			{ syncPendingTask: { cron: '* * * * *' } },
			{ jobs: { autoRun: async () => [{ cron: '0 0 * * *', queue: 'nightly' }] } },
		)
		const autoRun = fnConfig.jobs!.autoRun as (p: unknown) => Promise<unknown[]>
		await expect(autoRun({})).resolves.toEqual([
			{ cron: '0 0 * * *', queue: 'nightly' },
			{ cron: '* * * * *', queue: 'videos' },
		])
		const manual = apply({ syncPendingTask: { autoRun: false, cron: '* * * * *' } })
		expect(manual.jobs!.autoRun).toBeUndefined()
		expect(tasksOf(manual)).toEqual(['videoSyncPending'])
	})

	it('keeps the task (for the jobs schema) but no schedule or autoRun when disabled', () => {
		const config = apply({
			disabled: true,
			providers: [],
			syncPendingTask: { autoRun: true, cron: '* * * * *' },
		})
		expect(config.jobs?.tasks?.map((t) => t.slug)).toHaveLength(1)
		expect(config.jobs?.tasks?.[0]?.schedule).toBeUndefined()
		expect(config.jobs?.autoRun).toBeUndefined()
	})

	it('registers the orphan cleanup task only when asked, next to the sync task', () => {
		expect(tasksOf(apply({ orphans: { olderThanDays: 3 } }))).toEqual([])
		const config = apply({
			orphans: { task: { cron: '0 3 * * 0' } },
			syncPendingTask: { cron: '*/5 * * * *' },
		})
		expect(tasksOf(config)).toEqual(['videoSyncPending', 'videoCleanupOrphans'])
		expect(config.jobs!.tasks!.find((t) => t.slug === 'videoCleanupOrphans')!.schedule).toEqual([
			{ cron: '0 3 * * 0', queue: 'videos' },
		])
		expect(config.jobs!.autoRun).toEqual([
			{ cron: '*/5 * * * *', queue: 'videos' },
			{ cron: '0 3 * * 0', queue: 'videos' },
		])
		const disabled = apply({
			disabled: true,
			orphans: { task: { cron: '0 3 * * 0' } },
			providers: [],
		})
		expect(tasksOf(disabled)).toEqual(['videoCleanupOrphans'])
		expect(disabled.jobs?.autoRun).toBeUndefined()
	})
})

describe('orphan cleanup options', () => {
	it('defaults to a 7-day grace period, no creator and no task', () => {
		expect(resolveOptions(base).orphans).toEqual({ olderThanDays: 7 })
	})

	it('resolves the creator, grace period and task', () => {
		expect(
			resolveOptions({ ...base, orphans: { creator: 'my-site', olderThanDays: 0 } }).orphans,
		).toEqual({ creator: 'my-site', olderThanDays: 0 })
		expect(resolveOptions({ ...base, orphans: { creator: false } }).orphans.creator).toBe(false)
		expect(resolveOptions({ ...base, orphans: { task: true } }).orphans.task).toEqual({
			autoRun: false,
			cron: undefined,
			dryRun: true,
			queue: 'videos',
			schedule: undefined,
			slug: 'videoCleanupOrphans',
		})
		expect(
			resolveOptions({
				...base,
				orphans: {
					task: {
						autoRun: false,
						cron: '0 3 * * *',
						dryRun: false,
						queue: 'nightly',
						slug: 'orphans',
					},
				},
			}).orphans.task,
		).toEqual({
			autoRun: false,
			cron: '0 3 * * *',
			dryRun: false,
			queue: 'nightly',
			schedule: [{ cron: '0 3 * * *', queue: 'nightly' }],
			slug: 'orphans',
		})
	})

	it.each([
		[{ olderThanDays: -1 }, /olderThanDays/],
		[{ olderThanDays: Number.NaN }, /olderThanDays/],
		[{ creator: '' }, /orphans.creator/],
		[{ creator: 42 }, /orphans.creator/],
		[{ task: { cron: 'weekly' } }, /orphans.task.cron/],
	])('rejects invalid orphans option %#', (orphans, error) => {
		expect(() => resolveOptions({ ...base, orphans: orphans as never })).toThrow(error)
	})
})

describe('member upload options', () => {
	const req = (user: null | object) => ({ req: { user } }) as never

	it('leaves ownership, moderation and upload rules off by default', () => {
		const o = resolveOptions(base)
		expect(o.ownership).toBeUndefined()
		expect(o.moderation).toBeUndefined()
		expect(o.hooks).toEqual({})
		expect(o.upload).toMatchObject({
			allowedTypes: undefined,
			maxFileSize: undefined,
			validate: undefined,
		})
	})

	it('defaults owners and moderators to the admin user collection', async () => {
		const o = resolveOptions(
			{ ...base, moderation: true, ownership: true },
			{ adminUserSlug: 'admins' },
		)
		expect(o.ownership).toMatchObject({ field: 'owner', relationTo: 'admins' })
		await expect(
			Promise.resolve(o.ownership!.canAssign(req({ collection: 'admins', id: 1 }))),
		).resolves.toBe(false)
		expect(o.moderation!.field).toBe('moderation')
		await expect(
			Promise.resolve(o.moderation!.canModerate(req({ collection: 'admins', id: 1 }))),
		).resolves.toBe(true)
		await expect(
			Promise.resolve(o.moderation!.canModerate(req({ collection: 'members', id: 1 }))),
		).resolves.toBe(false)
		await expect(Promise.resolve(o.moderation!.canModerate(req(null)))).resolves.toBe(false)
		await expect(
			Promise.resolve(o.moderation!.defaultStatus({ canModerate: true, req: {} as never })),
		).resolves.toBe('approved')
		await expect(
			Promise.resolve(o.moderation!.defaultStatus({ canModerate: false, req: {} as never })),
		).resolves.toBe('pending')
	})

	it('accepts custom fields and rules', () => {
		const o = resolveOptions({
			...base,
			moderation: { field: 'review' },
			ownership: { field: 'uploader', relationTo: 'members' },
		})
		expect(o.ownership).toMatchObject({ field: 'uploader', relationTo: 'members' })
		expect(o.moderation!.field).toBe('review')
	})

	it('normalises allowed types and validates the upload rules', () => {
		expect(
			resolveOptions({ ...base, upload: { allowedTypes: [' Video/* ', '.MKV'] } }).upload
				.allowedTypes,
		).toEqual(['video/*', '.mkv'])
		expect(() => resolveOptions({ ...base, upload: { maxFileSize: 0 } })).toThrow(/maxFileSize/)
		expect(() => resolveOptions({ ...base, upload: { maxDurationSeconds: -1 } })).toThrow(
			/maxDurationSeconds/,
		)
		expect(() => resolveOptions({ ...base, upload: { allowedTypes: [''] } })).toThrow(
			/allowedTypes/,
		)
		expect(() => resolveOptions({ ...base, upload: { allowedTypes: 'video/*' as never } })).toThrow(
			/allowedTypes/,
		)
		expect(() => resolveOptions({ ...base, upload: { validate: 'yes' as never } })).toThrow(
			/validate/,
		)
		expect(() => resolveOptions({ ...base, hooks: { onReady: 'no' as never } })).toThrow(
			/hooks.onReady/,
		)
		expect(() => resolveOptions({ ...base, ownership: { field: 'owner.id' } })).toThrow(
			/ownership.field/,
		)
		expect(() =>
			resolveOptions({ ...base, moderation: { field: 'x' }, ownership: { field: 'x' } }),
		).toThrow(/must differ/)
	})

	it('adds the owner and moderation fields to the collection', () => {
		const config = videoPlugin({ ...base, moderation: true, ownership: true })({
			admin: { user: 'members' },
			collections: [],
		} as unknown as Config) as Config
		const fields = config.collections!.find((c) => c.slug === 'videos')!.fields as {
			name?: string
			relationTo?: string
			type: string
		}[]
		expect(fields.find((f) => f.name === 'owner')).toMatchObject({
			relationTo: 'members',
			type: 'relationship',
		})
		expect(fields.find((f) => f.name === 'moderation')).toMatchObject({ type: 'select' })
		const without = videoPlugin(base)({ collections: [] } as unknown as Config) as Config
		const plain = without.collections!.find((c) => c.slug === 'videos')!.fields as {
			name?: string
		}[]
		expect(plain.some((f) => f.name === 'owner' || f.name === 'moderation')).toBe(false)
	})
})

describe('videoField', () => {
	interface FieldShape {
		admin?: { components?: { Field?: unknown }; description?: string }
		relationTo: string
		type: string
	}

	it('adds the upload input by default', () => {
		const field = videoField({
			name: 'hero',
			admin: { description: 'Hero' },
			collectionSlug: 'clips',
		}) as unknown as FieldShape
		expect(field).toMatchObject({ relationTo: 'clips', type: 'relationship' })
		expect(field.admin).toMatchObject({
			components: {
				Field: {
					clientProps: { collectionSlug: 'clips' },
					path: 'payload-video-streaming/client#VideoRelationshipField',
				},
			},
			description: 'Hero',
		})
	})

	it('leaves the default picker with upload: false, and respects a custom Field', () => {
		expect(
			(videoField({ name: 'hero', upload: false }) as unknown as FieldShape).admin,
		).toBeUndefined()
		const custom = videoField({
			name: 'hero',
			admin: { components: { Field: 'my#Field' } },
		}) as unknown as FieldShape
		expect(custom.admin!.components!.Field).toBe('my#Field')
	})
})

describe('audio track options', () => {
	it('are on by default and can be turned off', () => {
		expect(resolveOptions(base).audioTracks).toEqual({ enabled: true })
		expect(resolveOptions({ ...base, audioTracks: false }).audioTracks).toEqual({ enabled: false })
		const sourceUrl = () => 'https://cdn.example.com/a.mp3'
		expect(
			resolveOptions({ ...base, audioTracks: { sourceCollection: 'media', sourceUrl } })
				.audioTracks,
		).toEqual({
			enabled: true,
			sourceCollection: 'media',
			sourceUrl,
		})
	})

	it('rejects bad values', () => {
		expect(() =>
			resolveOptions({ ...base, audioTracks: { sourceCollection: 'bad slug!' } }),
		).toThrow(/sourceCollection/)
		expect(() =>
			resolveOptions({ ...base, audioTracks: { sourceUrl: 'https://x' as never } }),
		).toThrow(/sourceUrl/)
	})

	it('needs an existing upload collection, and mounts no endpoints when off', async () => {
		const plugin = (options: object, collections: Config['collections'] = []) =>
			videoPlugin({ providers: [new StubProvider()], ...options })({
				collections,
			} as Config) as Config
		// Checked when Payload starts, so a collection added by a later plugin counts.
		const init = (collections: Record<string, { config: { upload?: unknown } }>) =>
			plugin({ audioTracks: { sourceCollection: 'media' } }).onInit!({ collections } as never)
		await expect(init({})).rejects.toThrow(/"media" isn't one/)
		await expect(init({ media: { config: {} } })).rejects.toThrow(/upload collection/)
		await expect(init({ media: { config: { upload: true } } })).resolves.toBeUndefined()
		const paths = (options: object) =>
			(plugin(options).collections?.find((c) => c.slug === 'videos')?.endpoints || []).map(
				(e) => (e as { path: string }).path,
			)
		expect(paths({})).toContain('/:id/audio-tracks')
		expect(paths({ audioTracks: false })).not.toContain('/:id/audio-tracks')
		expect(paths({ audioTracks: false })).not.toContain('/:id/audio-tracks/:trackId')
	})
})

describe('stats options', () => {
	const stub = () => new StubProvider({ stats: true })

	it('are on for every provider by default, cached 15 minutes, 30 days by default, with every admin table', () => {
		expect(resolveOptions({ providers: [stub()] }).stats).toEqual({
			admin: { collapsed: false, sections: ['totals', 'daily', 'countries', 'retention'] },
			cacheSeconds: 900,
			defaultRange: '30d',
			enabled: true,
		})
	})

	it('configure the admin panel: its tables and whether it starts collapsed, or no panel', () => {
		expect(
			resolveOptions({
				providers: [stub()],
				stats: { admin: { collapsed: true, sections: ['daily', 'totals'] } },
			}).stats.admin,
		).toEqual({
			collapsed: true,
			sections: ['daily', 'totals'],
		})
		expect(resolveOptions({ providers: [stub()], stats: { admin: false } }).stats.admin).toBe(false)
		expect(() =>
			resolveOptions({ providers: [stub()], stats: { admin: { sections: ['charts' as never] } } }),
		).toThrow(/unknown section "charts"/)
	})

	it('can be turned off, limited to providers, and configured', () => {
		expect(resolveOptions({ providers: [stub()], stats: false }).stats.enabled).toBe(false)
		expect(
			resolveOptions({
				providers: [stub()],
				stats: { cacheSeconds: 0, defaultRange: '7d', providers: ['stub'] },
			}).stats,
		).toEqual({
			admin: { collapsed: false, sections: ['totals', 'daily', 'countries', 'retention'] },
			cacheSeconds: 0,
			defaultRange: '7d',
			enabled: true,
			providers: ['stub'],
		})
	})

	it('rejects bad values', () => {
		expect(() => resolveOptions({ providers: [stub()], stats: { cacheSeconds: -1 } })).toThrow(
			/cacheSeconds/,
		)
		expect(() =>
			resolveOptions({ providers: [stub()], stats: { defaultRange: '1y' as never } }),
		).toThrow(/defaultRange/)
		expect(() => resolveOptions({ providers: [stub()], stats: { providers: ['nope'] } })).toThrow(
			/unknown provider "nope"/,
		)
	})

	it('mounts no stats endpoints when off', () => {
		const paths = (options: object) =>
			(
				(
					videoPlugin({ providers: [stub()], ...options })({} as Config) as Config
				).collections?.find((c: { slug: string }) => c.slug === 'videos')?.endpoints || []
			).map((e: { path: string }) => e.path)
		expect(paths({})).toEqual(expect.arrayContaining(['/:id/stats', '/stats/library']))
		expect(paths({ stats: false })).not.toEqual(expect.arrayContaining(['/:id/stats']))
		expect(paths({ stats: false })).not.toContain('/stats/library')
	})
})

describe('watermark options', () => {
	const plugin = (options: object) => videoPlugin({ ...base, ...options })({} as Config) as Config
	const collection = (config: Config, slug: string) =>
		config.collections?.find((c) => c.slug === slug)
	const names = (fields: { name?: string; type: string }[]) => fields.map((f) => f.name ?? f.type)
	const paths = (config: Config) =>
		(collection(config, 'videos')!.endpoints || []).map((e) => e.path)

	it('are off by default: no collection, field or endpoint', () => {
		expect(resolveOptions(base).watermarks).toBeUndefined()
		const config = plugin({})
		expect(collection(config, 'video-watermarks')).toBeUndefined()
		expect(names(collection(config, 'videos')!.fields as never)).not.toContain('watermark')
		expect(paths(config)).not.toContain('/watermarks/options')
	})

	it('fill defaults from the rest of the options', () => {
		expect(resolveOptions({ ...base, watermarks: true }).watermarks).toEqual({
			slug: 'video-watermarks',
		})
		expect(
			resolveOptions({
				...base,
				collection: { adminGroup: 'Media' },
				poster: { imageCollection: 'media' },
				watermarks: { default: ' Brand ' },
			}).watermarks,
		).toEqual({
			adminGroup: 'Media',
			default: 'Brand',
			imageCollection: 'media',
			slug: 'video-watermarks',
		})
	})

	it('add the collection, the read-only video field and the options endpoint', () => {
		const config = plugin({ watermarks: { access: { read: () => true }, slug: 'logos' } })
		const watermarks = collection(config, 'logos')!
		expect(names(watermarks.fields as never)).toEqual([
			'name',
			'url',
			'position',
			'row',
			'imageUrl',
			'profiles',
		])
		expect(Object.keys(watermarks.access!).sort()).toEqual(['create', 'delete', 'read', 'update'])
		expect(watermarks.access!.read!({} as never)).toBe(true)
		const field = collection(config, 'videos')!.fields.find(
			(f) => 'name' in f && f.name === 'watermark',
		) as unknown as {
			access: { update: () => boolean }
			relationTo: string
		}
		expect(field.relationTo).toBe('logos')
		expect(field.access.update()).toBe(false)
		expect(paths(config)).toContain('/watermarks/options')
	})

	it('take an image collection and an override', () => {
		const config = plugin({
			watermarks: {
				imageCollection: 'media',
				override: (c: object) => ({ ...c, custom: { yes: true } }),
			},
		})
		const watermarks = collection(config, 'video-watermarks')!
		expect(names(watermarks.fields as never)).toContain('image')
		expect(watermarks.custom).toEqual({ yes: true })
	})

	it('keep the collection when the plugin is disabled, without hooks', () => {
		expect(
			collection(plugin({ disabled: true, watermarks: true }), 'video-watermarks')!.hooks,
		).toEqual({})
	})

	it('reject bad values and clashing slugs', () => {
		expect(() => resolveOptions({ ...base, watermarks: { slug: 'bad slug' } })).toThrow(
			/watermarks.slug/,
		)
		expect(() => resolveOptions({ ...base, watermarks: { slug: 'videos' } })).toThrow(/must differ/)
		expect(() => resolveOptions({ ...base, watermarks: { default: '' } })).toThrow(
			/watermarks.default/,
		)
		expect(() => resolveOptions({ ...base, watermarks: { imageCollection: '' } })).toThrow(
			/imageCollection/,
		)
		expect(() => resolveOptions({ ...base, watermarks: { override: 'x' as never } })).toThrow(
			/override/,
		)
		expect(() => resolveOptions({ ...base, watermarks: 'yes' as never })).toThrow(
			/true, false or an object/,
		)
		expect(() =>
			videoPlugin({ ...base, watermarks: true })({
				collections: [{ slug: 'video-watermarks', fields: [] }],
			} as unknown as Config),
		).toThrow(/"video-watermarks" already exists/)
	})
})
