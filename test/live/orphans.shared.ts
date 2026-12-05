/**
 * @description Live orphan cleanup against a real provider account in .env (skipped without
 * credentials). One file per provider (orphans-<provider>.test.ts), since each boots its own
 * Payload.
 *
 * Only ever touches videos this run creates: every cleanup call is filtered by a creator unique to
 * the run (`payload-video-streaming-test-orphans-<time>`), the first call is a dry run that must
 * find nothing, and teardown deletes whatever the run created.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { VideoProvider } from '../../src/core/provider.js'
import { getVideo } from '../../src/index.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import { cloudflareOptionsFromEnv } from '../../src/providers/cloudflare/env.js'
import { muxOptionsFromEnv } from '../../src/providers/mux/env.js'
import type { TestContext } from '../helpers/payload.js'
import {
	setupBunnyPayload,
	setupCloudflarePayload,
	setupMuxPayload,
	SLUG,
} from '../helpers/payload.js'

const PUBLIC_SAMPLE =
	process.env.VIDEO_LIVE_IMPORT_URL ||
	'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'

const cloudflare = cloudflareOptionsFromEnv()
const mux = muxOptionsFromEnv()
const bunny = bunnyOptionsFromEnv()

const PROVIDERS = [
	{
		enabled: Boolean(cloudflare?.accountId && cloudflare.apiToken),
		id: 'cloudflare',
		options: () => ({
			...cloudflare,
			apiBaseUrl: undefined,
			deliveryBaseUrl: undefined,
			upload: { maxDurationSeconds: 60 },
		}),
		setup: setupCloudflarePayload,
	},
	{
		enabled: Boolean(mux?.tokenId && mux.tokenSecret),
		id: 'mux',
		options: () => ({
			...mux,
			apiBaseUrl: undefined,
			delivery: undefined,
			upload: { ...mux?.upload, test: true },
		}),
		setup: setupMuxPayload,
	},
	{
		enabled: Boolean(bunny?.libraryId && bunny.apiKey && bunny.cdnHostname),
		id: 'bunny',
		options: () => ({ ...bunny, apiBaseUrl: undefined, embedBaseUrl: undefined }),
		setup: setupBunnyPayload,
	},
]

export const describeLiveOrphanCleanup = (id: 'bunny' | 'cloudflare' | 'mux') => {
	const entry = PROVIDERS.find((p) => p.id === id)!
	describe.skipIf(!entry.enabled)(`live orphan cleanup (${entry.id})`, () => {
		const creator = `payload-video-streaming-test-orphans-${Date.now()}`
		const created = new Set<string>()
		let ctx: TestContext
		let provider: VideoProvider

		/** @description A video at the provider with this run's creator and no document. */
		const importOrphan = async (title: string) => {
			const asset = await provider.importFromUrl!({
				creator,
				signedPlayback: false,
				title,
				url: PUBLIC_SAMPLE,
			})
			created.add(asset.assetId)
			return asset.assetId
		}

		/**
		 * @description Calls `fn` until `done` accepts its result (or the time is up), and returns the
		 * last result.
		 */
		const until = async <T>(
			fn: () => Promise<T>,
			done: (value: T) => boolean,
			timeoutMs = 120_000,
		): Promise<T> => {
			const start = Date.now()
			let value = await fn()
			while (!done(value) && Date.now() - start < timeoutMs) {
				await new Promise((r) => setTimeout(r, 3000))
				value = await fn()
			}
			return value
		}

		/** @description Deletes can take a moment to show in reads. */
		const waitGone = async (assetId: string) =>
			(await until(
				async () => provider.getAsset({ assetId }),
				(asset) => !asset,
			)) === null

		beforeAll(async () => {
			ctx = await entry.setup({
				pluginOptions: { orphans: { creator }, upload: { creator: () => creator } },
				providerOptions: entry.options() as object,
			})
			provider = ctx.provider
		})

		afterAll(async () => {
			for (const assetId of created) {
				await provider?.deleteAsset({ assetId }).catch(() => {})
			}
			await ctx?.cleanup()
		})

		it('finds nothing in the real account before the run created anything (dry run)', async () => {
			const result = await getVideo(ctx.payload).cleanupOrphans({ olderThanDays: 0 })
			expect(result).toMatchObject({ creator, deleted: 0, dryRun: true, orphans: [], scanned: 0 })
		})

		it('lists only the unreferenced video in a dry run, then deletes it and keeps the tracked one', async () => {
			const api = getVideo(ctx.payload)
			const orphanId = await importOrphan('payload-video-streaming live: orphan')
			const tracked = await api.importFromUrl({
				data: { title: 'payload-video-streaming live: tracked' },
				url: PUBLIC_SAMPLE,
			})
			created.add(tracked.assetId!)

			// Lists can lag behind a new video for a few seconds (Bunny).
			const graced = await until(
				async () => api.cleanupOrphans(),
				(r) => r.scanned === 2,
			)
			// Inside the grace period: skipped.
			expect(graced.orphans).toEqual([])
			expect(graced.recent).toBe(1)

			const dry = await api.cleanupOrphans({ olderThanDays: 0 })
			expect(dry.orphans).toEqual([
				expect.objectContaining({
					assetId: orphanId,
					creator,
					deleted: false,
					provider: entry.id,
					reason: 'unreferenced',
				}),
			])
			expect(dry.orphans[0]!.createdAt).toBeTruthy()
			await expect(provider.getAsset({ assetId: orphanId })).resolves.not.toBeNull()

			const done = await api.cleanupOrphans({ dryRun: false, olderThanDays: 0 })
			expect(done).toMatchObject({ deleted: 1, failed: 0 })
			await expect(waitGone(orphanId)).resolves.toBe(true)
			await expect(provider.getAsset({ assetId: tracked.assetId! })).resolves.not.toBeNull()
		})

		it('deletes a video whose delete failed when its document was deleted', async () => {
			const api = getVideo(ctx.payload)
			const { docs } = await ctx.payload.find({ collection: SLUG, limit: 1, overrideAccess: true })
			const doc = docs[0] as unknown as { assetId: string; id: number | string }
			const spy = vi
				.spyOn(provider, 'deleteAsset')
				.mockRejectedValueOnce(new Error('simulated outage'))
			try {
				await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
			} finally {
				spy.mockRestore()
			}
			await expect(provider.getAsset({ assetId: doc.assetId })).resolves.not.toBeNull()

			// Included despite the grace period, because its document asked for the delete.
			const dry = await api.cleanupOrphans()
			expect(dry.orphans).toEqual([
				expect.objectContaining({ assetId: doc.assetId, reason: 'failedDelete' }),
			])
			const done = await api.cleanupOrphans({ dryRun: false })
			expect(done.deleted).toBe(1)
			await expect(waitGone(doc.assetId)).resolves.toBe(true)
			// Lists can keep showing deleted videos for a while (Mux).
			expect(
				(
					await until(
						async () => api.cleanupOrphans({ olderThanDays: 0 }),
						(r) => r.scanned === 0,
					)
				).orphans,
			).toEqual([])
		})
	})
}
