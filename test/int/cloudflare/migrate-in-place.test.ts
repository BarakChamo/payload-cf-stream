/**
 * @description MigrateFromCfStream() in place: keeping the old `cf-stream-videos` slug, so ids and relationships
 * stay as they are. Runs on every database adapter (TEST_DB).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cfStreamLegacyFields, migrateFromCfStream } from '../../../src/index.js'
import { setupCloudflarePayload, Users } from '../../helpers/payload.js'

const LEGACY = 'cf-stream-videos'

const legacyDoc = (n: number, extra: Record<string, unknown> = {}) => ({
	allowedOrigins: ['example.com'],
	captions: [{ generated: true, label: 'English', language: 'en', status: 'inprogress' }],
	cloudflare: { status: { state: 'ready' }, uid: `uid${n}` },
	creator: 'user-1',
	downloads: { audio: null, mp4: 'ready', mp4Percent: 100 },
	duration: 10,
	encodingProgress: 100,
	error: { code: null, message: null },
	height: 720,
	meta: { campaign: 'launch' },
	readyToStream: true,
	replacedStreamUID: null,
	requireSignedURLs: n % 2 === 0,
	size: 1234,
	status: 'ready',
	streamUID: `uid${n}`,
	thumbnailTimestampPct: 0.25,
	title: `Legacy ${n}`,
	width: 1280,
	...extra,
})

describe('in place, keeping the old slug', () => {
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
	let migratedId: number | string
	let doneId: number | string

	beforeAll(async () => {
		ctx = await setupCloudflarePayload({
			configOverrides: { collections: [Users] },
			pluginOptions: {
				collection: {
					override: (c) => ({
						...c,
						access: { read: () => true },
						fields: [...c.fields, ...cfStreamLegacyFields()],
					}),
					slug: LEGACY,
				},
			},
		})
		// Documents as payload-cf-stream left them. The status column may already have been converted to
		// The new values (e.g. by a Postgres migration), so the status comes from the stored payload.
		const { status: _status, ...old } = legacyDoc(7, {
			cloudflare: { status: { state: 'inprogress' }, uid: 'uid7' },
			requireSignedURLs: true,
		})
		const create = async (data: object, context = {}) =>
			(await ctx.payload.create({
				collection: LEGACY as never,
				context,
				data: data as never,
				overrideAccess: true,
			})) as unknown as {
				id: number | string
			}
		migratedId = (await create(old)).id
		doneId = (
			await create(
				{
					assetId: 'uid8',
					provider: 'cloudflare',
					status: 'ready',
					streamUID: 'uid8',
					title: 'Already migrated',
				},
				{ videoSkipSync: true },
			)
		).id
	})

	afterAll(async () => {
		await ctx?.cleanup()
	})

	it('maps the renamed fields on the same documents (ids unchanged)', async () => {
		await expect(
			migrateFromCfStream({ dryRun: true, from: LEGACY, payload: ctx.payload }),
		).resolves.toMatchObject({ migrated: 1, mode: 'in-place' })
		const result = await migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY })
		expect(result).toMatchObject({ idMap: {}, migrated: 1, mode: 'in-place', skipped: 1, total: 2 })
		const doc = (await ctx.payload.findByID({
			id: migratedId,
			collection: LEGACY as never,
			overrideAccess: true,
		})) as any
		expect(doc).toMatchObject({
			assetId: 'uid7',
			progress: 100,
			provider: 'cloudflare',
			signedPlayback: true,
			status: 'processing',
			thumbnailTime: 2.5,
			title: 'Legacy 7',
		})
		// Fields that kept their names are untouched.
		expect(doc).toMatchObject({
			allowedOrigins: ['example.com'],
			duration: 10,
			meta: { campaign: 'launch' },
		})
		const done = (await ctx.payload.findByID({
			id: doneId,
			collection: LEGACY as never,
			overrideAccess: true,
		})) as unknown as { title: string }
		expect(done.title).toBe('Already migrated')
	})

	it('is idempotent', async () => {
		await expect(
			migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY }),
		).resolves.toMatchObject({ migrated: 0, skipped: 2 })
	})

	it('needs the legacy fields to read the old values', async () => {
		const collections = ctx.payload.collections as Record<
			string,
			{ config: { fields: { name?: string }[] } }
		>
		const config = collections[LEGACY]!.config
		const fields = config.fields
		config.fields = fields.filter((f) => f.name !== 'streamUID')
		try {
			await expect(
				migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY }),
			).rejects.toThrow(/cfStreamLegacyFields/)
		} finally {
			config.fields = fields
		}
	})
})
