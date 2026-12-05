import type { PayloadRequest } from 'payload'
/**
 * @description Uploading with a watermark: choosing one, the default, and what the provider
 * applies.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import type { WatermarkDoc } from '../../src/types.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import { defined } from '../helpers/defined.js'
import { assetOf, CAPABILITIES, pendingId, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json, readDoc } from './_helpers.js'
import {
	applied,
	createWatermark,
	expectApplied,
	expectWatermark,
	setupWatermarks,
	storedProfileOf,
	supported,
	uploadVideo,
	watermarkOf,
	WM,
} from './_watermarks.js'

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupWatermarks()
})

afterAll(async () => {
	await cleanup(ctx)
})

/** @description Whether server uploads can carry a watermark with the selected provider. */
const watermarksServerUploads = supported !== false && CAPABILITIES.serverUpload

/** @description Whether the provider applied a watermark to the asset. */
const hasWatermark = (assetId: null | string | undefined): boolean =>
	Boolean(applied(ctx, defined(assetId, 'the asset id')))

/** @description Imports a video with a watermark, where the provider can import, and checks it. */
const expectImportApplied = async (req: PayloadRequest, watermarkId: number | string) => {
	if (!CAPABILITIES.importFromUrl) {
		return
	}
	const imported = await getVideo(ctx.payload).importFromUrl({
		req,
		url: 'https://example.com/video.mp4',
		watermark: watermarkId,
	})
	expect(hasWatermark(imported.assetId)).toBe(true)
}

describe('uploading with a watermark', () => {
	let brand: WatermarkDoc
	let other: WatermarkDoc

	beforeAll(async () => {
		const created = await createWatermark(ctx, { name: 'Brand' })
		brand = created.body.doc
		const second = await createWatermark(ctx, { name: 'Other', position: 'top-left' })
		other = second.body.doc
	})

	/** @description A watermark id the provider must refuse (one that doesn't exist where supported). */
	const refusedChoice = () => (supported === false ? other.id : '999999')
	const refusedStatus = supported === false ? 501 : 400
	/** @description The upload body choosing `brand`, where watermarks are supported. */
	const brandChoice = () => (supported === false ? {} : { watermark: brand.id })
	const keptWatermarkId = () => (supported === false ? undefined : brand.id)

	it('lists the watermarks uploaders can choose, with the default', async () => {
		const res = await ctx.api('GET', `/${SLUG}/watermarks/options`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = await json<{ default: unknown; watermarks: { name: string }[] }>(res)
		expect(body.default).toBe(brand.id)
		expect(body.watermarks.map((w) => w.name)).toStrictEqual(
			expect.arrayContaining(['Brand', 'Other']),
		)
		const asViewer = await ctx.api('GET', `/${SLUG}/watermarks/options`, { as: 'viewer' })
		expect(asViewer.status).toBe(403)
	})

	it.skipIf(supported === false)('applies the chosen watermark, the default, or none', async () => {
		const chosen = await uploadVideo(ctx, { watermark: other.id })
		expect(chosen.status).toBe(201)
		await expect(watermarkOf(ctx, chosen.body.id)).resolves.toMatchObject({ id: other.id })

		const byDefault = await uploadVideo(ctx, {})
		await expect(watermarkOf(ctx, byDefault.body.id)).resolves.toMatchObject({ id: brand.id })

		const none = await uploadVideo(ctx, { watermark: null })
		await expect(watermarkOf(ctx, none.body.id)).resolves.toBeNull()

		const otherAsset = assetOf(ctx, chosen.body)
		const defaultAsset = assetOf(ctx, byDefault.body)
		const noneAsset = assetOf(ctx, none.body)
		await expectApplied(ctx, otherAsset, other, { horizontal_align: 'left', vertical_align: 'top' })
		await expectApplied(ctx, defaultAsset, brand, {
			horizontal_align: 'right',
			vertical_align: 'bottom',
			width: '15%',
		})
		expect(applied(ctx, noneAsset)).toBeNull()
		expect(pendingId(none.body)).toMatch(/./u)
	})

	it.skipIf(!watermarksServerUploads)(
		'applies a watermark to server uploads and imports',
		async () => {
			const service = getVideo(ctx.payload)
			const req = await createLocalRequest(ctx.payload)
			const doc = await service.uploadFile({
				file: new Uint8Array([1, 2, 3]),
				filename: 'server.mp4',
				req,
				watermark: other.id,
			})
			expect(doc.watermark).toBe(other.id)
			expect(hasWatermark(doc.assetId)).toBe(true)
			await expectImportApplied(req, other.id)
		},
	)

	it('refuses unknown watermarks and invalid choices', async () => {
		const unknown = await uploadVideo(ctx, { watermark: refusedChoice() })
		expect(unknown.status).toBe(refusedStatus)
		const invalid = await uploadVideo(ctx, { watermark: { id: 1 } })
		expect(invalid.status).toBe(400)
	})

	it.skipIf(supported !== false)(
		"uploads without a watermark where the provider can't burn one in",
		async () => {
			const res = await uploadVideo(ctx, {})
			expect(res.status).toBe(201)
			await expect(watermarkOf(ctx, res.body.id)).resolves.toBeNull()
		},
	)

	it("can't be changed on the video after upload", async () => {
		const res = await uploadVideo(ctx, brandChoice())
		await ctx.api('PATCH', `/${SLUG}/${res.body.id}`, {
			as: 'editor',
			body: { title: 'Renamed', watermark: other.id },
		})
		const doc = await readDoc(ctx, res.body.id)
		expect(doc.title).toBe('Renamed')
		expectWatermark(await watermarkOf(ctx, res.body.id), keptWatermarkId())
	})

	it.skipIf(supported === false)(
		'uploads without a watermark when the default no longer exists',
		async () => {
			const options = defined(getVideo(ctx.payload).options.watermarks, 'the watermarks options')
			options.default = 'Deleted long ago'
			try {
				const res = await uploadVideo(ctx, {})
				expect(res.status).toBe(201)
				await expect(watermarkOf(ctx, res.body.id)).resolves.toBeNull()
				expect(applied(ctx, assetOf(ctx, res.body))).toBeNull()
			} finally {
				options.default = 'Brand'
			}
		},
	)

	it.skipIf(supported !== 'profiles')(
		'creates a missing provider profile at upload time (e.g. a provider added later)',
		async () => {
			// Written past the hooks, as if the watermark predated the provider.
			await ctx.payload.db.updateOne({
				id: other.id,
				collection: WM,
				data: { profiles: null },
				req: await createLocalRequest(ctx.payload),
			})
			const res = await uploadVideo(ctx, { watermark: other.id })
			expect(res.status).toBe(201)
			const stored = await storedProfileOf(ctx, other.id)
			expect(stored).toMatch(/./u)
			expect(applied(ctx, assetOf(ctx, res.body))).toBe(stored)
		},
	)
})
