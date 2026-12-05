import type { CollectionSlug, PayloadRequest, Where } from 'payload'

import { collectionConfig, isCollectionSlug } from './guards.js'

export type CollectionOperation = 'create' | 'delete' | 'read' | 'update'

type AccessFn = (args: Record<string, unknown>) => unknown

const isAccessFn = (value: unknown): value is AccessFn => typeof value === 'function'

/** @description A where constraint as returned by an access function (any non-null object). */
const isWhere = (value: unknown): value is Where => typeof value === 'object' && value !== null

/**
 * @description The collection's slug and its access function for an operation (`undefined` when it
 * has none). Throws when the collection doesn't exist.
 */
const findAccessFn = (
	req: PayloadRequest,
	collectionSlug: string,
	operation: CollectionOperation,
): { accessFn: AccessFn | undefined; slug: CollectionSlug } => {
	if (!isCollectionSlug(req.payload, collectionSlug)) {
		throw new Error(`[payload-video-streaming] collection "${collectionSlug}" not found`)
	}
	// Typed as always present, but an unsanitized config may not set it.
	const access = collectionConfig(req.payload, collectionSlug)?.access
	const accessFn: unknown = access?.[operation]
	return { accessFn: isAccessFn(accessFn) ? accessFn : undefined, slug: collectionSlug }
}

/**
 * @description Raw result of a collection's access function: `true`, `false`, or a where constraint.
 * Without an access function, any logged-in user is allowed (Payload's default).
 */
export const resolveCollectionAccess = async ({
	collectionSlug,
	operation,
	req,
}: {
	collectionSlug: string
	operation: CollectionOperation
	req: PayloadRequest
}): Promise<boolean | Where> => {
	const { accessFn } = findAccessFn(req, collectionSlug, operation)
	if (accessFn === undefined) {
		return Boolean(req.user)
	}
	const result: unknown = await accessFn({ req })
	if (typeof result === 'boolean') {
		return result
	}
	return isWhere(result) ? result : false
}

/**
 * @description Evaluates a collection's access control for an operation, the same way on Payload 3 and 4.
 * Where-query results are resolved against the specific document id.
 */
export const hasCollectionAccess = async ({
	id,
	collectionSlug,
	data,
	operation,
	req,
}: {
	collectionSlug: string
	data?: Record<string, unknown>
	id?: number | string
	operation: CollectionOperation
	req: PayloadRequest
}): Promise<boolean> => {
	const { accessFn, slug } = findAccessFn(req, collectionSlug, operation)
	if (accessFn === undefined) {
		return Boolean(req.user)
	}
	const result: unknown = await accessFn({ id, data, req })
	if (typeof result === 'boolean') {
		return result
	}
	if (!isWhere(result)) {
		return false
	}
	if (id === undefined) {
		// A where constraint without a specific document (e.g. create) – treat as allowed.
		return true
	}
	const { totalDocs } = await req.payload.count({
		collection: slug,
		overrideAccess: true,
		req,
		where: { and: [{ id: { equals: id } }, result] },
	})
	return totalDocs > 0
}
