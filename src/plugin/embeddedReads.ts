import type {
	Access,
	AccessArgs,
	AccessResult,
	CollectionConfig,
	PayloadRequest,
	Where,
} from 'payload'

import { embeddedVideoIds } from '../fields.js'
import type { ResolvedVideoOptions } from '../types.js'
import { isRecord, isTruthy, slugOf } from '../utils/guards.js'

/**
 * @description The fields visitors get on a video they can read only because it's embedded: what a player needs.
 * Everything else (owner, `meta`, `creator`, the provider's raw data…) is left out. Add more with
 * `playback.embeddedFields`.
 */
export const EMBEDDED_VIDEO_FIELDS = [
	'id',
	'title',
	'provider',
	'assetId',
	'playbackId',
	'status',
	'readyToStream',
	'signedPlayback',
	'progress',
	'duration',
	'width',
	'height',
	'thumbnailTime',
	'poster',
	'captions',
	'error',
	'playback',
	'createdAt',
	'updatedAt',
] as const

const BASE_ACCESS_KEY = 'payload-video-streaming:embedded-base-access'

type AccessCache = Map<string, Promise<boolean>>

const isAccessCache = (value: unknown): value is AccessCache => value instanceof Map

/** @description The request's memo of base-access answers, created on first use. */
const accessCache = (req: PayloadRequest): AccessCache => {
	const existing = req.context[BASE_ACCESS_KEY]
	if (isAccessCache(existing)) {
		return existing
	}
	const cache: AccessCache = new Map()
	req.context[BASE_ACCESS_KEY] = cache
	return cache
}

/** @description Constraints that keep restricted videos (signed, or not approved) out. */
const unrestrictedWhere = (options: ResolvedVideoOptions): Where[] => {
	const unrestricted: Where[] = [
		{ or: [{ signedPlayback: { equals: false } }, { signedPlayback: { exists: false } }] },
	]
	if (options.moderation) {
		const field = options.moderation.field
		unrestricted.push({ or: [{ [field]: { equals: 'approved' } }, { [field]: { exists: false } }] })
	}
	return unrestricted
}

/** @description Whether the collection's own read access allows a video (memoized per request). */
const baseAllowsFor =
	(collection: CollectionConfig, original: Access) =>
	async (req: PayloadRequest, id: number | string): Promise<boolean> => {
		const cache = accessCache(req)
		const key = `${collection.slug}:${String(id)}`
		let result = cache.get(key)
		if (!result) {
			result = (async () => {
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the args Payload itself passes for a by-id read; AccessArgs' declared shape (numeric id, version-specific fields) doesn't cover string ids
				const base: AccessResult = await original({ id, req } as unknown as AccessArgs)
				if (base === true) {
					return true
				}
				if (!isTruthy(base)) {
					return false
				}
				const { totalDocs } = await req.payload.count({
					collection: slugOf(collection.slug),
					overrideAccess: true,
					req,
					where: { and: [base, { id: { equals: id } }] },
				})
				return totalDocs > 0
			})()
			cache.set(key, result)
		}
		return result
	}

/**
 * @description Wraps the videos collection's read access: whatever it allows, plus the videos that
 * documents read in the same request embed (see `videoField()`), unless they're restricted (signed
 * playback, or not approved with `moderation`). Payload's default (logged-in users) applies when no
 * access is set.
 */
export const withEmbeddedReads = (
	collection: CollectionConfig,
	options: ResolvedVideoOptions,
): CollectionConfig => {
	const original: Access = collection.access?.read ?? (({ req }) => Boolean(req.user))
	const unrestricted = unrestrictedWhere(options)
	const read: Access = async (args) => {
		const base = await original(args)
		if (base === true) {
			return true
		}
		const ids = embeddedVideoIds(args.req, collection.slug)
		if (ids.length === 0) {
			return base
		}
		const embedded: Where = { and: [{ id: { in: ids } }, ...unrestricted] }
		return isRecord(base) ? { or: [base, embedded] } : embedded
	}

	const baseAllows = baseAllowsFor(collection, original)
	const keep = new Set<string>([...EMBEDDED_VIDEO_FIELDS, ...options.playback.embeddedFields])
	const trimEmbedded = async ({ doc, req }: { doc: unknown; req: PayloadRequest }) => {
		if (!isRecord(doc)) {
			return doc
		}
		const docId = doc.id
		if (
			(typeof docId !== 'string' && typeof docId !== 'number') ||
			!embeddedVideoIds(req, collection.slug).some((id) => String(id) === String(docId))
		) {
			return doc
		}
		if (await baseAllows(req, docId)) {
			return doc
		}
		return Object.fromEntries(Object.entries(doc).filter(([key]) => keep.has(key)))
	}

	return {
		...collection,
		access: { ...collection.access, read },
		hooks: {
			...collection.hooks,
			afterRead: [...(collection.hooks?.afterRead ?? []), trimEmbedded],
		},
	}
}
