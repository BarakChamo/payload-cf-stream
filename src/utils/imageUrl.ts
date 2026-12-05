import type { PayloadRequest } from 'payload'

import { isCollectionSlug, isRecord } from './guards.js'
import { absoluteUrl } from './request.js'

/**
 * @description The upload document, or `null` when it can't be read (missing, no access, unknown
 * collection).
 */
const findMedia = async (
	collection: string,
	id: number | string,
	req: PayloadRequest,
): Promise<unknown> => {
	if (!isCollectionSlug(req.payload, collection)) {
		return null
	}
	return req.payload
		.findByID({
			id,
			collection,
			depth: 0,
			overrideAccess: !req.user,
			req,
			...(req.user ? { user: req.user } : {}),
		})
		.catch(() => null)
}

/**
 * @description The absolute URL of a document in an upload collection (an id, or the document when
 * populated), so providers can fetch it. An editor may only use images they can read; internal
 * writes (no user) aren't limited. Relative URLs (local storage) are made absolute with `serverURL`
 * or the request's origin.
 */
export const resolveImageUrl = async (
	collection: string,
	image: null | number | string | undefined | { id: number | string; url?: null | string },
	req: PayloadRequest,
): Promise<null | string> => {
	if (image === null || image === undefined || image === 0 || image === '') {
		return null
	}
	const media: unknown = typeof image === 'object' ? image : await findMedia(collection, image, req)
	const url = isRecord(media) ? media.url : undefined
	if (typeof url !== 'string' || url === '') {
		return null
	}
	return absoluteUrl(url, req) ?? url
}
