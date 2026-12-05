import type { Field, FieldHook, PayloadRequest, RelationshipField } from 'payload'

import { DEFAULT_COLLECTION_SLUG } from './options.js'
import { isRecord, optional } from './utils/guards.js'

type VideoId = number | string

const isIdSet = (value: unknown): value is Set<VideoId> => value instanceof Set

/** @description `req.context` key holding the ids of the videos a request's documents embed. */
const embeddedVideosKey = (collectionSlug: string): string =>
	`payload-video-streaming:embedded:${collectionSlug}`

/** @description Ids of the videos that documents read in this request embed through `videoField()`. */
export const embeddedVideoIds = (
	req: Pick<PayloadRequest, 'context'>,
	collectionSlug: string,
): VideoId[] => {
	// `context` is typed as always set, but callers outside a Payload request may omit it.
	const set = optional(req.context)?.[embeddedVideosKey(collectionSlug)]
	return isIdSet(set) ? [...set] : []
}

const idOf = (value: unknown): number | string | undefined => {
	if (typeof value === 'string' || typeof value === 'number') {
		return value
	}
	if (isRecord(value)) {
		return idOf('value' in value ? value.value : value.id)
	}
	return undefined
}

/**
 * @description Remembers which videos the document being read embeds, before Payload populates the relationship.
 * The videos collection's read access lets this request read those videos (unless they're
 * restricted), so visitors can watch videos on pages they can read. See `playback.embedded`.
 */
const rememberEmbedded =
	(collectionSlug: string): FieldHook =>
	({ req, value }: { req?: PayloadRequest; value?: unknown }) => {
		const values: unknown[] = Array.isArray(value) ? value : [value]
		const ids = values.map((v) => idOf(v)).filter((id) => id !== undefined)
		const context = req?.context
		if (ids.length > 0 && isRecord(context)) {
			const key = embeddedVideosKey(collectionSlug)
			const existing = context[key]
			const set = isIdSet(existing) ? existing : new Set<VideoId>()
			for (const id of ids) {
				set.add(id)
			}
			context[key] = set
		}
		return value
	}

export type VideoFieldArgs = {
	/** @description Slug of the videos collection if you changed it. */
	collectionSlug?: string
	/** @description Allow selecting multiple videos. */
	hasMany?: boolean
	name: string
	/**
	 * @description Show "Upload new video" under the picker, so editors can upload without leaving the document.
	 * Default true. Ignored when you set your own `admin.components.Field`.
	 */
	upload?: boolean
} & Partial<Omit<RelationshipField, 'hasMany' | 'name' | 'relationTo' | 'type'>>

/**
 * @description A relationship field pointing at the videos collection, for use in your own
 * collections (e.g. `posts.heroVideo`). Populate it with `depth >= 1` to get `playback` URLs.
 */
export const videoField = ({
	name,
	collectionSlug = DEFAULT_COLLECTION_SLUG,
	hasMany = false,
	upload = true,
	...rest
}: VideoFieldArgs): Field => {
	const admin = (rest.admin ?? {}) as NonNullable<RelationshipField['admin']>
	const customField = admin.components?.Field
	const hasCustomField = customField !== undefined && customField !== false && customField !== ''
	const withUpload =
		upload && !hasCustomField
			? {
					...admin,
					components: {
						...admin.components,
						Field: {
							clientProps: { collectionSlug },
							path: 'payload-video-streaming/client#VideoRelationshipField',
						},
					},
				}
			: rest.admin
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `rest` is RelationshipField's single/polymorphic union, which TS can't recombine with a runtime slug
	return {
		...rest,
		name,
		type: 'relationship',
		...(withUpload ? { admin: withUpload } : {}),
		hasMany,
		hooks: {
			...rest.hooks,
			afterRead: [rememberEmbedded(collectionSlug), ...(rest.hooks?.afterRead ?? [])],
		},
		relationTo: collectionSlug,
	} as Field
}
