import { expect } from 'vitest'

import { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import { FakeMux } from '../../src/testing/mux.js'
import type { WatermarkDoc } from '../../src/types.js'
/** @description Shared setup and helpers of the watermark suites (watermarks-*.test.ts). */
import { defined } from '../helpers/defined.js'
import { CAPABILITIES, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { json, readDoc } from './_helpers.js'
import type { ErrorResponse, UploadResponse } from './_helpers.js'

export const WM = 'video-watermarks'
export const LOGO = 'https://example.com/logo.png'
/** @description How the selected provider burns watermarks in (`false`: it can't). */
export const supported = CAPABILITIES.watermarks ?? false

type Role = 'admin' | 'editor' | 'viewer'

/** @description The body of `POST`/`PATCH /video-watermarks`. */
export type WatermarkResponse = ErrorResponse & { doc: WatermarkDoc }

export const setupWatermarks = async (): Promise<TestContext> =>
	setupTestPayload({ pluginOptions: { watermarks: { default: 'Brand' } } })

export const createWatermark = async (
	ctx: TestContext,
	data: Record<string, unknown>,
	as: Role = 'editor',
) => {
	const res = await ctx.api('POST', `/${WM}`, {
		as,
		body: { position: 'bottom-right', url: LOGO, ...data },
	})
	return { body: await json<WatermarkResponse>(res), status: res.status }
}

export const updateWatermark = async (
	ctx: TestContext,
	id: number | string,
	body: Record<string, unknown>,
): Promise<WatermarkResponse> =>
	json<WatermarkResponse>(await ctx.api('PATCH', `/${WM}/${id}`, { as: 'editor', body }))

export const uploadVideo = async (ctx: TestContext, body: Record<string, unknown>) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { filename: 'clip.mp4', size: 1000, ...body },
	})
	return { body: await json<UploadResponse>(res), status: res.status }
}

/** @description The fake Cloudflare Stream behind `ctx` (the provider with watermark profiles). */
export const cloudflareFake = (ctx: TestContext): FakeCloudflareStream => {
	if (!(ctx.fake instanceof FakeCloudflareStream)) {
		throw new TypeError(`Expected the Cloudflare fake, got ${ctx.providerId}`)
	}
	return ctx.fake
}

/**
 * @description The watermark the fake applied to an asset: Cloudflare's profile uid, or Mux's
 * overlay input.
 */
export const applied = (ctx: TestContext, assetId: string): unknown => {
	if (ctx.fake instanceof FakeCloudflareStream) {
		return ctx.fake.videos.get(assetId)?.watermark?.uid ?? null
	}
	if (ctx.fake instanceof FakeMux) {
		return ctx.fake.overlays.get(assetId)?.[0] ?? null
	}
	return null
}

/** @description The id of the provider profile in a watermark's `profiles` JSON, if any. */
const profileIdIn = (profiles: unknown, providerId: string): string | undefined => {
	if (typeof profiles !== 'object' || profiles === null || !(providerId in profiles)) {
		return undefined
	}
	const byProvider: Record<string, unknown> = { ...profiles }
	const profile = byProvider[providerId]
	return typeof profile === 'object' &&
		profile !== null &&
		'id' in profile &&
		typeof profile.id === 'string'
		? profile.id
		: undefined
}

/** @description The id of a watermark's profile at the selected provider (fails when missing). */
export const profileOf = (watermark: WatermarkDoc, providerId: string): string =>
	defined(profileIdIn(watermark.profiles, providerId), `the ${providerId} profile`)

/**
 * @description The stored watermark's profile id at the selected provider, read past access
 * control.
 */
export const storedProfileOf = async (
	ctx: TestContext,
	id: number | string,
): Promise<string | undefined> => {
	const stored = await ctx.payload.findByID({ id, collection: WM, overrideAccess: true })
	return profileIdIn(stored.profiles, ctx.providerId)
}

/** @description A video's watermark, with an unset one as null. */
export const watermarkOf = async (ctx: TestContext, id: number | string) => {
	const doc = await readDoc(ctx, id)
	return doc.watermark ?? null
}

/**
 * @description Checks the watermark the provider applied to an asset: the stored profile (providers
 * with profiles), or an overlay with the logo at `overlay` (Mux).
 */
export const expectApplied = async (
	ctx: TestContext,
	assetId: string,
	watermark: WatermarkDoc,
	overlay: Record<string, string>,
): Promise<void> => {
	if (supported === 'profiles') {
		expect(applied(ctx, assetId)).toBe(await storedProfileOf(ctx, watermark.id))
		return
	}
	expect(applied(ctx, assetId)).toMatchObject({ overlay_settings: overlay, url: LOGO })
}

/** @description Checks a video's watermark: none when `expectedId` is undefined, else that one. */
export const expectWatermark = (value: unknown, expectedId: number | string | undefined): void => {
	if (expectedId === undefined) {
		expect(value).toBeNull()
		return
	}
	expect(value).toMatchObject({ id: expectedId })
}
