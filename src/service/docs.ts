import type { PayloadRequest, Where } from 'payload'

import type { ProviderRef } from '../core/provider.js'
import type { VideoDoc } from '../types.js'
import type { DocData } from './shared.js'
import { filled, SKIP_SYNC_CONTEXT_KEY, untyped } from './shared.js'

export const findDoc = async (
	slug: string,
	id: number | string,
	req: PayloadRequest,
	overrideAccess: boolean,
): Promise<VideoDoc> =>
	req.payload.findByID({
		id,
		collection: untyped(slug),
		depth: 0,
		overrideAccess,
		req,
	})

export const findDocByAsset = async (
	slug: string,
	providerId: string,
	ref: ProviderRef,
	req: PayloadRequest,
): Promise<null | VideoDoc> => {
	const match: Where[] = []
	if (filled(ref.assetId)) {
		match.push({ assetId: { equals: ref.assetId } })
	}
	if (filled(ref.uploadId)) {
		match.push({ uploadId: { equals: ref.uploadId } })
	}
	if (match.length === 0) {
		return null
	}
	const { docs } = await req.payload.find({
		collection: untyped(slug),
		depth: 0,
		limit: 1,
		overrideAccess: true,
		pagination: false,
		req,
		where: { and: [{ provider: { equals: providerId } }, { or: match }] },
	})
	const found: VideoDoc[] = docs
	return found[0] ?? null
}

/** @description Runs a write with the plugin's beforeChange push to the provider turned off. */
const silently = async (req: PayloadRequest, write: () => Promise<VideoDoc>): Promise<VideoDoc> => {
	const previous = req.context[SKIP_SYNC_CONTEXT_KEY]
	req.context[SKIP_SYNC_CONTEXT_KEY] = true
	try {
		return await write()
	} finally {
		req.context[SKIP_SYNC_CONTEXT_KEY] = previous
	}
}

export const updateDocSilently = async (
	slug: string,
	id: number | string,
	data: DocData,
	req: PayloadRequest,
): Promise<VideoDoc> =>
	silently(req, async () =>
		req.payload.update({
			id,
			collection: untyped(slug),
			context: { [SKIP_SYNC_CONTEXT_KEY]: true },
			data: untyped(data),
			depth: 0,
			overrideAccess: true,
			req,
		}),
	)

export const createDocSilently = async (
	slug: string,
	data: DocData,
	req: PayloadRequest,
): Promise<VideoDoc> =>
	silently(req, async () =>
		req.payload.create({
			collection: untyped(slug),
			context: { [SKIP_SYNC_CONTEXT_KEY]: true },
			data: untyped(data),
			depth: 0,
			overrideAccess: true,
			req,
		}),
	)
