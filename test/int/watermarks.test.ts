import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../src/index.js'
import type { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import type { FakeMux } from '../../src/testing/mux.js'
import { createLocalRequest } from '../../src/utils/localReq.js'
import {
	assetOf,
	CAPABILITIES,
	getDoc,
	pendingId,
	setupTestPayload,
	SLUG,
	type TestContext,
} from '../helpers/payload.js'

const WM = 'video-watermarks'
const LOGO = 'https://example.com/logo.png'
const supported = CAPABILITIES.watermarks ?? false

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({ pluginOptions: { watermarks: { default: 'Brand' } } })
})
afterAll(async () => {
	await ctx?.cleanup()
})

const createWatermark = async (
	data: Record<string, unknown>,
	as: 'admin' | 'editor' | 'viewer' = 'editor',
) => {
	const res = await ctx.api('POST', `/${WM}`, {
		as,
		body: { position: 'bottom-right', url: LOGO, ...data },
	})
	return { body: (await res.json()) as any, status: res.status }
}

/**
 * @description The watermark the fake applied to an asset: Cloudflare's profile uid, or Mux's
 * overlay input.
 */
const applied = (assetId: string): unknown => {
	if (ctx.providerId === 'cloudflare') {
		return (ctx.fake as unknown as FakeCloudflareStream).videos.get(assetId)?.watermark?.uid ?? null
	}
	if (ctx.providerId === 'mux') {
		return (ctx.fake as unknown as FakeMux).overlays.get(assetId)?.[0] ?? null
	}
	return null
}

const upload = async (body: Record<string, unknown>) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { filename: 'clip.mp4', size: 1000, ...body },
	})
	return { body: (await res.json()) as any, status: res.status }
}

describe('watermarks collection', () => {
	it('lets users with update access manage watermarks, and nobody else', async () => {
		const created = await createWatermark({ name: 'Access check' })
		expect(created.status).toBe(201)
		expect(created.body.doc).toMatchObject({
			imageUrl: LOGO,
			margin: 5,
			name: 'Access check',
			opacity: 100,
			position: 'bottom-right',
			scale: 15,
		})
		expect((await createWatermark({ name: 'Viewer' }, 'viewer')).status).toBe(403)
		// Viewers can't upload videos, so they can't read watermarks either.
		expect((await ctx.api('GET', `/${WM}/${created.body.doc.id}`, { as: 'viewer' })).status).toBe(
			403,
		)
		expect((await ctx.api('GET', `/${WM}/${created.body.doc.id}`, { as: 'editor' })).status).toBe(
			200,
		)
	})

	it('requires an image URL or upload', async () => {
		expect((await createWatermark({ name: 'No image', url: undefined })).status).toBe(400)
		expect(
			(await createWatermark({ name: 'Bad URL', url: 'ftp://example.com/a.png' })).status,
		).toBe(400)
	})

	it.skipIf(supported !== 'profiles')(
		'keeps a provider profile per settings, replacing and deleting it with the watermark',
		async () => {
			const fake = ctx.fake as unknown as FakeCloudflareStream
			const { body } = await createWatermark({
				margin: 2,
				name: 'Profiled',
				opacity: 80,
				scale: 20,
			})
			const first = body.doc.profiles[ctx.providerId].id as string
			expect(fake.watermarks.get(first)).toMatchObject({
				downloadedFrom: LOGO,
				name: 'Profiled',
				opacity: 0.8,
				padding: 0.02,
				position: 'lowerRight',
				scale: 0.2,
			})

			// A new name is only a label: the profile stays.
			const renamed = (await (
				await ctx.api('PATCH', `/${WM}/${body.doc.id}`, {
					as: 'editor',
					body: { name: 'Profiled 2' },
				})
			).json()) as any
			expect(renamed.doc.profiles[ctx.providerId].id).toBe(first)

			// Profiles can't change: new settings make a new one and delete the old one.
			const moved = (await (
				await ctx.api('PATCH', `/${WM}/${body.doc.id}`, {
					as: 'editor',
					body: { position: 'center' },
				})
			).json()) as any
			const second = moved.doc.profiles[ctx.providerId].id as string
			expect(second).not.toBe(first)
			expect(fake.watermarks.has(first)).toBe(false)
			expect(fake.watermarks.get(second)).toMatchObject({ position: 'center' })

			expect((await ctx.api('DELETE', `/${WM}/${body.doc.id}`, { as: 'editor' })).status).toBe(200)
			expect(fake.watermarks.has(second)).toBe(false)
		},
	)

	it.skipIf(supported !== 'profiles')(
		"shows the provider's refusal when the watermark is saved",
		async () => {
			const fake = ctx.fake as unknown as FakeCloudflareStream
			const before = fake.watermarks.size
			// Cloudflare takes PNG images only.
			const { body, status } = await createWatermark({
				name: 'JPEG',
				url: 'https://example.com/logo.jpg',
			})
			expect(status).toBe(400)
			expect(body.errors[0].message).toMatch(/could not create the watermark: .*PNG/)
			expect(fake.watermarks.size).toBe(before)
			expect(
				(
					await ctx.payload.count({
						collection: WM as never,
						overrideAccess: true,
						where: { name: { equals: 'JPEG' } },
					})
				).totalDocs,
			).toBe(0)
		},
	)
})

describe('uploading with a watermark', () => {
	let brand: any
	let other: any

	beforeAll(async () => {
		brand = (await createWatermark({ name: 'Brand' })).body.doc
		other = (await createWatermark({ name: 'Other', position: 'top-left' })).body.doc
	})

	it('lists the watermarks uploaders can choose, with the default', async () => {
		const res = await ctx.api('GET', `/${SLUG}/watermarks/options`, { as: 'editor' })
		expect(res.status).toBe(200)
		const body = (await res.json()) as any
		expect(body.default).toBe(brand.id)
		expect(body.watermarks.map((w: { name: string }) => w.name)).toEqual(
			expect.arrayContaining(['Brand', 'Other']),
		)
		expect((await ctx.api('GET', `/${SLUG}/watermarks/options`, { as: 'viewer' })).status).toBe(403)
	})

	it.skipIf(!supported)('applies the chosen watermark, the default, or none', async () => {
		const chosen = await upload({ watermark: other.id })
		expect(chosen.status).toBe(201)
		expect((await getDoc(ctx, chosen.body.id)).watermark).toMatchObject({ id: other.id })

		const byDefault = await upload({})
		expect((await getDoc(ctx, byDefault.body.id)).watermark).toMatchObject({ id: brand.id })

		const none = await upload({ watermark: null })
		expect((await getDoc(ctx, none.body.id)).watermark ?? null).toBeNull()

		const otherAsset = assetOf(ctx, chosen.body)
		const defaultAsset = assetOf(ctx, byDefault.body)
		const noneAsset = assetOf(ctx, none.body)
		if (supported === 'profiles') {
			const profiles = (id: number | string) =>
				ctx.payload.findByID({ id, collection: WM as never, overrideAccess: true }) as any
			expect(applied(otherAsset)).toBe((await profiles(other.id)).profiles[ctx.providerId].id)
			expect(applied(defaultAsset)).toBe((await profiles(brand.id)).profiles[ctx.providerId].id)
		} else {
			expect(applied(otherAsset)).toMatchObject({
				overlay_settings: { horizontal_align: 'left', vertical_align: 'top' },
				url: LOGO,
			})
			expect(applied(defaultAsset)).toMatchObject({
				overlay_settings: { horizontal_align: 'right', vertical_align: 'bottom', width: '15%' },
				url: LOGO,
			})
		}
		expect(applied(noneAsset)).toBeNull()
		expect(pendingId(none.body)).toBeTruthy()
	})

	it.skipIf(!supported || !CAPABILITIES.serverUpload)(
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
			expect(applied(doc.assetId!)).toBeTruthy()
			if (CAPABILITIES.importFromUrl) {
				const imported = await service.importFromUrl({
					req,
					url: 'https://example.com/video.mp4',
					watermark: other.id,
				})
				expect(applied(imported.assetId!)).toBeTruthy()
			}
		},
	)

	it('refuses unknown watermarks and invalid choices', async () => {
		expect((await upload({ watermark: supported ? '999999' : other.id })).status).toBe(
			supported ? 400 : 501,
		)
		expect((await upload({ watermark: { id: 1 } })).status).toBe(400)
	})

	it.skipIf(Boolean(supported))(
		"uploads without a watermark where the provider can't burn one in",
		async () => {
			const res = await upload({})
			expect(res.status).toBe(201)
			expect((await getDoc(ctx, res.body.id)).watermark ?? null).toBeNull()
		},
	)

	it("can't be changed on the video after upload", async () => {
		const res = await upload(supported ? { watermark: brand.id } : {})
		await ctx.api('PATCH', `/${SLUG}/${res.body.id}`, {
			as: 'editor',
			body: { title: 'Renamed', watermark: other.id },
		})
		const doc = await getDoc(ctx, res.body.id)
		expect(doc.title).toBe('Renamed')
		expect(doc.watermark ?? null).toEqual(
			supported ? expect.objectContaining({ id: brand.id }) : null,
		)
	})

	it.skipIf(!supported)(
		'uploads without a watermark when the default no longer exists',
		async () => {
			const options = getVideo(ctx.payload).options.watermarks!
			options.default = 'Deleted long ago'
			try {
				const res = await upload({})
				expect(res.status).toBe(201)
				expect((await getDoc(ctx, res.body.id)).watermark ?? null).toBeNull()
				expect(applied(assetOf(ctx, res.body))).toBeNull()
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
			} as never)
			const res = await upload({ watermark: other.id })
			expect(res.status).toBe(201)
			const stored = (await ctx.payload.findByID({
				id: other.id,
				collection: WM as never,
				overrideAccess: true,
			})) as any
			expect(stored.profiles[ctx.providerId].id).toBeTruthy()
			expect(applied(assetOf(ctx, res.body))).toBe(stored.profiles[ctx.providerId].id)
		},
	)
})
