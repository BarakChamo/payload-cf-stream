/**
 * @description Document helpers for suites built on the Payload test harness; `./payload.js`
 * re-exports all of them.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import type { VideoDoc } from '../../src/types.js'
import { defined } from './defined.js'
import { SKIP_SYNC, SLUG } from './payloadContext.js'
import type { TestContext } from './payloadContext.js'
import { typed } from './typed.js'

/**
 * @description Creates an asset in the fake and a document tracking it (without calling the
 * provider).
 */
export const createVideoDoc = async (
	ctx: TestContext,
	data: Partial<VideoDoc> = {},
): Promise<{ assetId: string; doc: VideoDoc }> => {
	const status = data.status ?? 'ready'
	const { assetId, playbackId } = ctx.fake.addAsset({
		signedPlayback: Boolean(data.signedPlayback),
		status,
	})
	const created = await ctx.payload.create({
		collection: SLUG,
		context: SKIP_SYNC,
		data: typed<never>({
			assetId,
			...(playbackId !== undefined && playbackId !== '' ? { playbackId } : {}),
			provider: ctx.providerId,
			readyToStream: status === 'ready',
			status,
			title: 'v',
			...data,
		}),
		overrideAccess: true,
	})
	return { assetId, doc: typed<VideoDoc>(created) }
}

interface UploadLike {
	assetId?: null | string
	upload: { ref: { assetId?: null | string; uploadId?: null | string } }
}

/**
 * @description The asset behind an upload result (`POST /upload` or `createUpload`). Providers that
 * create the asset up front (Cloudflare) already have it; two-step providers (Mux) get the file
 * delivered first.
 */
export const assetOf = (ctx: TestContext, upload: UploadLike): string =>
	upload.assetId ?? upload.upload.ref.assetId ?? ctx.fake.simulateUpload(upload.upload.ref).assetId

/**
 * @description The id a fake knows a pending upload by: its asset id, or (two-step providers) its
 * upload id.
 */
export const pendingId = (upload: UploadLike): string =>
	defined(upload.assetId ?? upload.upload.ref.assetId ?? upload.upload.ref.uploadId, 'pending id')

/** @description Polls until `fn` returns a truthy value. */
export const waitFor = async <T>(
	fn: () => Promise<T> | T,
	{ interval = 25, timeout = 5000 } = {},
): Promise<T> => {
	const start = Date.now()
	let last: T
	do {
		last = await fn()
		const done = Boolean(last)
		if (done) {
			return last
		}
		await sleep(interval)
	} while (Date.now() - start < timeout)
	throw new Error(`waitFor timed out after ${timeout}ms (last value: ${JSON.stringify(last)})`)
}
