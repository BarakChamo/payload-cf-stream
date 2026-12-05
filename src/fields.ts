import type { Field, FieldHook, PayloadRequest, RelationshipField } from 'payload'

import { DEFAULT_COLLECTION_SLUG } from './options.js'

/** @description `req.context` key holding the ids of the videos a request's documents embed. */
export const embeddedVideosKey = (collectionSlug: string): string =>
	`payload-video-streaming:embedded:${collectionSlug}`

/** @description Ids of the videos that documents read in this request embed through `videoField()`. */
export const embeddedVideoIds = (
	req: Pick<PayloadRequest, 'context'>,
	collectionSlug: string,
): (number | string)[] => {
	const set = req.context?.[embeddedVideosKey(collectionSlug)]
	return set instanceof Set ? [...(set as Set<number | string>)] : []
}

const idOf = (value: unknown): number | string | undefined => {
	if (typeof value === 'string' || typeof value === 'number') {
		return value
	}
	if (value && typeof value === 'object') {
		const v = value as { id?: unknown; value?: unknown }
		return idOf('value' in v ? v.value : v.id)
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
	({ req, value }) => {
		const ids = (Array.isArray(value) ? value : [value]).map(idOf).filter((id) => id !== undefined)
		if (ids.length > 0 && req?.context) {
			const key = embeddedVideosKey(collectionSlug)
			const set =
				(req.context[key] as Set<number | string> | undefined) ?? new Set<number | string>()
			for (const id of ids) {
				set.add(id)
			}
			req.context[key] = set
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
	const withUpload =
		upload && !admin.components?.Field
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
