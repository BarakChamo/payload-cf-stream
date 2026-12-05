import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { cfStreamLegacyCollection, migrateFromCfStream } from '../../../src/index.js'
/**
 * @description MigrateFromCfStream(): copying payload-cf-stream documents into the new `videos`
 * collection. Runs on every database adapter (TEST_DB).
 */
import { defined } from '../../helpers/defined.js'
import { Posts, setupCloudflarePayload, SLUG, Users } from '../../helpers/payload.js'
import { untyped } from '../../helpers/typed.js'
import { asDoc, cleanup, readDoc } from '../_helpers.js'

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

describe('copy into the new collection', () => {
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
	const ids: (number | string)[] = []

	beforeAll(async () => {
		ctx = await setupCloudflarePayload({
			configOverrides: { collections: [Users, Posts, cfStreamLegacyCollection()] },
		})
		const create = async (data: object) => {
			const created = await ctx.payload.create({
				collection: untyped(LEGACY),
				data: untyped(data),
				overrideAccess: true,
			})
			return asDoc(created).id
		}
		const first = await create(legacyDoc(1))
		const second = await create(
			legacyDoc(2, { readyToStream: false, status: 'inprogress', thumbnailTimestampPct: null }),
		)
		const third = await create(legacyDoc(3, { replacedStreamUID: 'old3', status: 'pendingupload' }))
		const empty = await create({ title: 'never uploaded' })
		ids.push(first, second, third, empty)
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	const countVideos = async () => {
		const { totalDocs } = await ctx.payload.count({ collection: SLUG, overrideAccess: true })
		return totalDocs
	}

	/** @description Reads the copy of the legacy document created `n`-th (0-based). */
	const readCopy = async (idMap: Record<string, number | string>, n: number) =>
		readDoc(ctx, defined(idMap[String(ids[n])], `copy of legacy document ${n}`))

	it('counts without writing in a dry run', async () => {
		const result = await migrateFromCfStream({ dryRun: true, payload: ctx.payload })
		expect(result).toMatchObject({ dryRun: true, migrated: 3, mode: 'copy', skipped: 1, total: 4 })
		await expect(countVideos()).resolves.toBe(0)
	})

	it('copies every document with a video, mapping the fields', async () => {
		const result = await migrateFromCfStream({ payload: ctx.payload })
		expect(result).toMatchObject({ dryRun: false, migrated: 3, mode: 'copy', skipped: 1, total: 4 })
		expect(Object.keys(result.idMap).toSorted()).toStrictEqual(
			ids.slice(0, 3).map(String).toSorted(),
		)

		const first = await readCopy(result.idMap, 0)
		expect(first).toMatchObject({
			allowedOrigins: ['example.com'],
			assetId: 'uid1',
			captions: [{ generated: true, label: 'English', language: 'en', status: 'processing' }],
			creator: 'user-1',
			downloads: { mp4: 'ready', mp4Percent: 100 },
			duration: 10,
			height: 720,
			meta: { campaign: 'launch' },
			progress: 100,
			provider: 'cloudflare',
			providerData: { uid: 'uid1' },
			readyToStream: true,
			signedPlayback: false,
			size: 1234,
			status: 'ready',
			thumbnailTime: 2.5,
			title: 'Legacy 1',
			width: 1280,
		})
		// Readable through the plugin, with playback URLs built from the stored data.
		expect(first.playback).toMatchObject({ assetId: 'uid1', provider: 'cloudflare' })

		const second = await readCopy(result.idMap, 1)
		expect(second).toMatchObject({
			signedPlayback: true,
			status: 'processing',
			thumbnailTime: null,
		})
		const third = await readCopy(result.idMap, 2)
		expect(third).toMatchObject({ replacedAssetId: 'old3', status: 'waiting' })
	})

	it('is idempotent', async () => {
		const result = await migrateFromCfStream({ payload: ctx.payload })
		expect(result).toMatchObject({ idMap: {}, migrated: 0, skipped: 4, total: 4 })
		await expect(countVideos()).resolves.toBe(3)
	})

	it('never calls Cloudflare', () => {
		expect(ctx.fake.requests).toStrictEqual([])
	})

	it('explains a missing legacy collection', async () => {
		await expect(migrateFromCfStream({ from: 'nope', payload: ctx.payload })).rejects.toThrow(
			/cfStreamLegacyCollection/u,
		)
	})
})
