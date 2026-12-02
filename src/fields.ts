import type { Field, RelationshipField } from 'payload'

import { DEFAULT_COLLECTION_SLUG } from './options.js'

export type VideoFieldArgs = {
  /** Slug of the videos collection if you changed it. */
  collectionSlug?: string
  /** Allow selecting multiple videos. */
  hasMany?: boolean
  name: string
} & Partial<Omit<RelationshipField, 'hasMany' | 'name' | 'relationTo' | 'type'>>

/**
 * A relationship field pointing at the videos collection, for use in your own
 * collections (e.g. `posts.heroVideo`). Populate it with `depth >= 1` to get `playback` URLs.
 */
export const videoField = ({
  name,
  collectionSlug = DEFAULT_COLLECTION_SLUG,
  hasMany = false,
  ...rest
}: VideoFieldArgs): Field =>
  ({
    ...rest,
    name,
    type: 'relationship',
    hasMany,
    relationTo: collectionSlug,
  }) as Field
