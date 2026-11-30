import type { PayloadRequest, Where } from 'payload'

import { Forbidden } from 'payload'

export type CollectionOperation = 'create' | 'delete' | 'read' | 'update'

/**
 * Evaluates a collection's access control for an operation, the same way on Payload 3 and 4.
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
  const collection = req.payload.collections[collectionSlug as keyof typeof req.payload.collections]
  if (!collection) {
    throw new Error(`[payload-cf-stream] collection "${collectionSlug}" not found`)
  }
  const accessFn = collection.config.access?.[operation] as
    | ((args: Record<string, unknown>) => boolean | Promise<boolean | Where> | Where)
    | undefined
  if (!accessFn) {
    return Boolean(req.user)
  }
  const result = await accessFn({ id, data, req })
  if (typeof result === 'boolean') {
    return result
  }
  if (!result || typeof result !== 'object') {
    return false
  }
  if (id === undefined) {
    // A where constraint without a specific document (e.g. create) – treat as allowed.
    return true
  }
  const { totalDocs } = await req.payload.count({
    collection: collectionSlug as never,
    overrideAccess: true,
    req,
    where: { and: [{ id: { equals: id } }, result] },
  })
  return totalDocs > 0
}

export const assertCollectionAccess = async (
  args: Parameters<typeof hasCollectionAccess>[0],
): Promise<void> => {
  if (!(await hasCollectionAccess(args))) {
    throw new Forbidden(args.req.t)
  }
}
