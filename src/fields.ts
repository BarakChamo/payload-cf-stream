import type { Field, RelationshipField } from 'payload'

import { DEFAULT_COLLECTION_SLUG } from './options.js'

export type VideoFieldArgs = {
  /** Slug of the videos collection if you changed it. */
  collectionSlug?: string
  /** Allow selecting multiple videos. */
  hasMany?: boolean
  name: string
  /**
   * Show "Upload new video" under the picker, so editors can upload without leaving the document.
   * Default true. Ignored when you set your own `admin.components.Field`.
   */
  upload?: boolean
} & Partial<Omit<RelationshipField, 'hasMany' | 'name' | 'relationTo' | 'type'>>

/**
 * A relationship field pointing at the videos collection, for use in your own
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
            Field: { clientProps: { collectionSlug }, path: 'payload-video-streaming/client#VideoRelationshipField' },
          },
        }
      : rest.admin
  return {
    ...rest,
    name,
    type: 'relationship',
    ...(withUpload ? { admin: withUpload } : {}),
    hasMany,
    relationTo: collectionSlug,
  } as Field
}
