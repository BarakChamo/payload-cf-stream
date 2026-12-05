import type { Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cfStreamLegacyFields, migrateFromCfStream } from '../../../src/index.js'
import { defined } from '../../helpers/defined.js'
import { setupCloudflarePayload, Users } from '../../helpers/payload.js'
/**
 * @description MigrateFromCfStream() in place: keeping the old `cf-stream-videos` slug, so ids and relationships
 * stay as they are. Runs on every database adapter (TEST_DB).
 */
import { untyped } from '../../helpers/typed.js'
import { asDoc, cleanup } from '../_helpers.js'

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

const withoutField = (fields: Field[], name: string): Field[] =>
	fields.filter((f) => !('name' in f) || f.name !== name)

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
		// the new values (e.g. by a Postgres migration), so the status comes from the stored payload.
		const { status: _status, ...old } = legacyDoc(7, {
			cloudflare: { status: { state: 'inprogress' }, uid: 'uid7' },
			requireSignedURLs: true,
		})
		const create = async (data: object, context = {}) => {
			const doc = asDoc(
				await ctx.payload.create({
					collection: untyped(LEGACY),
					context,
					data: untyped(data),
					overrideAccess: true,
				}),
			)
			return doc.id
		}
		migratedId = await create(old)
		doneId = await create(
			{
				assetId: 'uid8',
				provider: 'cloudflare',
				status: 'ready',
				streamUID: 'uid8',
				title: 'Already migrated',
			},
			{ videoSkipSync: true },
		)
	})

	const readLegacy = async (id: number | string) =>
		asDoc(await ctx.payload.findByID({ id, collection: untyped(LEGACY), overrideAccess: true }))

	afterAll(async () => {
		await cleanup(ctx)
	})

	it('maps the renamed fields on the same documents (ids unchanged)', async () => {
		await expect(
			migrateFromCfStream({ dryRun: true, from: LEGACY, payload: ctx.payload }),
		).resolves.toMatchObject({ migrated: 1, mode: 'in-place' })
		const result = await migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY })
		expect(result).toMatchObject({ idMap: {}, migrated: 1, mode: 'in-place', skipped: 1, total: 2 })
		const doc = await readLegacy(migratedId)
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
		const done = await readLegacy(doneId)
		expect(done.title).toBe('Already migrated')
	})

	it('is idempotent', async () => {
		await expect(
			migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY }),
		).resolves.toMatchObject({ migrated: 0, skipped: 2 })
	})

	it('needs the legacy fields to read the old values', async () => {
		const { config } = defined(new Map(Object.entries(ctx.payload.collections)).get(LEGACY), LEGACY)
		const fields = config.fields
		config.fields = withoutField(fields, 'streamUID')
		try {
			await expect(
				migrateFromCfStream({ from: LEGACY, payload: ctx.payload, to: LEGACY }),
			).rejects.toThrow(/cfStreamLegacyFields/u)
		} finally {
			config.fields = fields
		}
	})
})
