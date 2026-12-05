import { describe, expect, it } from 'vitest'

import { DEFAULT_COLLECTION_SLUG, resolveOptions } from '../../src/options.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'
import { base } from './options-support.js'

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
			/`providers` is required.*cloudflareStream/u,
		)
		expect(() => resolveOptions(typed({}))).toThrow(/`providers` is required/u)
		expect(() => resolveOptions({ disabled: true, providers: [] })).not.toThrow()
		expect(() => resolveOptions({ providers: typed('cloudflare') })).toThrow(/must be an array/u)
	})

	it('validates providers, their ids and defaultProvider', () => {
		expect(() => resolveOptions({ providers: [new StubProvider(), new StubProvider()] })).toThrow(
			/two providers use the id "stub"/u,
		)
		expect(() =>
			resolveOptions({ defaultProvider: 'mux', providers: [new StubProvider()] }),
		).toThrow(/`defaultProvider` is "mux", but no provider with that id is configured \("stub"\)/u)
		expect(() =>
			resolveOptions({
				defaultProvider: 'b',
				providers: [new StubProvider({ id: 'a' }), new StubProvider({ id: 'b' })],
			}),
		).not.toThrow()
		expect(() => resolveOptions({ providers: [typed(null)] })).toThrow(/must be a provider/u)
	})

	it('caps the token lifetime at the strictest provider', () => {
		const strict = Object.assign(new StubProvider({ id: 'strict' }), { maxTokenTtlSeconds: 600 })
		const o = resolveOptions({ providers: [new StubProvider(), strict] })
		expect(o.playback).toMatchObject({ expiresIn: 600, maxTokenTtlSeconds: 600 })
		expect(() => resolveOptions({ playback: { expiresIn: 601 }, providers: [strict] })).toThrow(
			/between 1 and 600 seconds/u,
		)
	})

	it.each([
		[{ collection: { slug: 'bad slug!' } }, /slug/u],
		[{ playback: { expiresIn: 90_000 } }, /expiresIn/u],
		[{ playback: { expiresIn: 0 } }, /expiresIn/u],
		[{ upload: { thumbnailTime: -1 } }, /thumbnailTime/u],
		[{ playback: { coverDuration: { factor: 0.5 } } }, /coverDuration/u],
		[{ playback: { coverDuration: { marginSeconds: -1 } } }, /coverDuration/u],
		[{ syncPendingTask: { batchSize: 0 } }, /batchSize/u],
		[{ syncPendingTask: { batchSize: 1.5 } }, /batchSize/u],
		[{ syncPendingTask: { cron: 'every minute' } }, /cron/u],
		[{ syncPendingTask: { cron: '* * *' } }, /cron/u],
	])('rejects invalid option %#', (extra, error) => {
		expect(() => resolveOptions({ ...base, ...extra })).toThrow(error)
	})

	it('resolves the sync-pending task option', () => {
		expect(resolveOptions(base).syncPendingTask).toBeUndefined()
		// Task only (queue/run it yourself)
		expect(resolveOptions({ ...base, syncPendingTask: true }).syncPendingTask).toStrictEqual({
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
