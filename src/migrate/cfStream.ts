/**
 * Migration from `payload-cf-stream` (the Cloudflare-only predecessor of this plugin).
 *
 * Two ways to run it:
 * - **Copy** (`from` ≠ `to`): keep the old collection readable with `cfStreamLegacyCollection()`, copy
 *   every document into the new `videos` collection, then remove the old collection. Documents get new
 *   ids; the result's `idMap` maps old ids to new ones so you can update relationships.
 * - **In place** (`from` = `to`): keep the old slug (`collection: { slug: 'cf-stream-videos' }`) and
 *   add `cfStreamLegacyFields()` with `collection.override` while migrating. Ids and relationships stay
 *   as they are. Remove the legacy fields afterwards.
 *
 * Both are idempotent: documents that were already migrated are skipped.
 */
import type { CollectionConfig, Field, Payload, PayloadRequest } from 'payload'

import type { VideoStatus } from '../core/status.js'
import type { VideoDoc } from '../types.js'

import { isVideoStatus } from '../core/status.js'
import { cloudflareStatus } from '../providers/cloudflare/mapping.js'
import { SERVICE_KEY, SKIP_SYNC_CONTEXT_KEY } from '../service.js'
import { createLocalRequest } from '../utils/localReq.js'

export const CF_STREAM_LEGACY_SLUG = 'cf-stream-videos'

/** A document as `payload-cf-stream` stored it. */
export type LegacyCfStreamDoc = {
  allowedOrigins?: null | string[]
  captions?: null | { generated?: boolean | null; id?: null | string; label?: null | string; language: string; status?: null | string }[]
  cloudflare?: null | Record<string, unknown>
  creator?: null | string
  downloads?: null | { audio?: null | string; audioPercent?: null | number; mp4?: null | string; mp4Percent?: null | number }
  duration?: null | number
  encodingProgress?: null | number
  error?: null | { code?: null | string; message?: null | string }
  height?: null | number
  id: number | string
  lastSyncedAt?: null | string
  meta?: null | Record<string, unknown>
  readyAt?: null | string
  readyToStream?: boolean | null
  replacedStreamUID?: null | string
  requireSignedURLs?: boolean | null
  size?: null | number
  status?: null | string
  streamUID?: null | string
  thumbnailTimestampPct?: null | number
  title?: null | string
  uploadedAt?: null | string
  width?: null | number
}

const legacyStatus = (doc: LegacyCfStreamDoc): null | VideoStatus => {
  if (isVideoStatus(doc.status)) {
    return doc.status
  }
  if (doc.status) {
    return cloudflareStatus(doc.status)
  }
  // In place on a database whose status column was already converted: fall back to the raw payload.
  const state = (doc.cloudflare?.status as { state?: string } | undefined)?.state
  return state ? cloudflareStatus(state) : null
}

const neutralProgressStatus = (status: null | string | undefined): null | string =>
  status === 'inprogress' ? 'processing' : (status ?? null)

/** Fields that only differ in name or meaning between the two plugins (what an in-place migration writes). */
export const mapCfStreamFields = (doc: LegacyCfStreamDoc, provider = 'cloudflare'): Partial<VideoDoc> => {
  const pct = doc.thumbnailTimestampPct
  const duration = doc.duration
  return {
    assetId: doc.streamUID ?? null,
    progress: doc.encodingProgress ?? null,
    provider,
    providerData: doc.cloudflare ?? null,
    replacedAssetId: doc.replacedStreamUID ?? null,
    signedPlayback: Boolean(doc.requireSignedURLs),
    status: legacyStatus(doc),
    thumbnailTime:
      typeof pct === 'number' && typeof duration === 'number' && duration > 0 ? Math.round(pct * duration * 1000) / 1000 : null,
  }
}

/** Maps a whole `payload-cf-stream` document to the new schema (what a copy writes). */
export const mapCfStreamDoc = (doc: LegacyCfStreamDoc, provider = 'cloudflare'): Partial<VideoDoc> => ({
  allowedOrigins: doc.allowedOrigins ?? [],
  captions: (doc.captions ?? []).map((c) => ({
    generated: Boolean(c.generated),
    label: c.label ?? null,
    language: c.language,
    status: neutralProgressStatus(c.status),
  })),
  creator: doc.creator ?? null,
  downloads: {
    audio: neutralProgressStatus(doc.downloads?.audio),
    audioPercent: doc.downloads?.audioPercent ?? null,
    mp4: neutralProgressStatus(doc.downloads?.mp4),
    mp4Percent: doc.downloads?.mp4Percent ?? null,
  },
  duration: doc.duration ?? null,
  error: { code: doc.error?.code ?? null, message: doc.error?.message ?? null },
  height: doc.height ?? null,
  lastSyncedAt: doc.lastSyncedAt ?? null,
  meta: doc.meta ?? null,
  readyAt: doc.readyAt ?? null,
  readyToStream: Boolean(doc.readyToStream),
  size: doc.size ?? null,
  title: doc.title ?? null,
  uploadedAt: doc.uploadedAt ?? null,
  width: doc.width ?? null,
  ...mapCfStreamFields(doc, provider),
})

const LEGACY_STATUSES = ['pendingupload', 'downloading', 'queued', 'inprogress', 'ready', 'error', 'live-inprogress']

/**
 * The `payload-cf-stream` fields whose names changed, hidden. Add them to the videos collection while
 * migrating in place, so the old values can still be read:
 *
 * ```ts
 * videoPlugin({ collection: { slug: 'cf-stream-videos', override: (c) => ({ ...c, fields: [...c.fields, ...cfStreamLegacyFields()] }) } })
 * ```
 */
export const cfStreamLegacyFields = (): Field[] => [
  { name: 'streamUID', type: 'text', admin: { hidden: true }, index: true },
  { name: 'encodingProgress', type: 'number', admin: { hidden: true } },
  { name: 'requireSignedURLs', type: 'checkbox', admin: { hidden: true } },
  { name: 'thumbnailTimestampPct', type: 'number', admin: { hidden: true } },
  { name: 'replacedStreamUID', type: 'text', admin: { hidden: true } },
  { name: 'cloudflare', type: 'json', admin: { hidden: true } },
]

/**
 * The `payload-cf-stream` collection's data schema, without hooks, endpoints or admin components. Add it
 * next to the plugin to copy its documents into the new collection with `migrateFromCfStream()`, then
 * remove it.
 */
export const cfStreamLegacyCollection = ({ slug = CF_STREAM_LEGACY_SLUG }: { slug?: string } = {}): CollectionConfig => ({
  slug,
  admin: { group: 'Legacy', useAsTitle: 'title' },
  fields: [
    { name: 'title', type: 'text', index: true },
    { name: 'streamUID', type: 'text', index: true, unique: true },
    { name: 'status', type: 'select', index: true, options: LEGACY_STATUSES },
    { name: 'readyToStream', type: 'checkbox', defaultValue: false },
    { name: 'requireSignedURLs', type: 'checkbox', defaultValue: false },
    { name: 'allowedOrigins', type: 'text', hasMany: true },
    { name: 'thumbnailTimestampPct', type: 'number', max: 1, min: 0 },
    { name: 'duration', type: 'number' },
    { name: 'width', type: 'number' },
    { name: 'height', type: 'number' },
    { name: 'size', type: 'number' },
    { name: 'encodingProgress', type: 'number', max: 100, min: 0 },
    { name: 'creator', type: 'text' },
    { name: 'uploadedAt', type: 'date' },
    { name: 'readyAt', type: 'date' },
    { name: 'lastSyncedAt', type: 'date' },
    {
      name: 'error',
      type: 'group',
      fields: [
        { name: 'code', type: 'text' },
        { name: 'message', type: 'text' },
      ],
    },
    { name: 'meta', type: 'json' },
    {
      name: 'captions',
      type: 'array',
      fields: [
        { name: 'language', type: 'text', required: true },
        { name: 'label', type: 'text' },
        { name: 'generated', type: 'checkbox' },
        { name: 'status', type: 'text' },
      ],
    },
    {
      name: 'downloads',
      type: 'group',
      fields: [
        { name: 'mp4', type: 'text' },
        { name: 'mp4Percent', type: 'number' },
        { name: 'audio', type: 'text' },
        { name: 'audioPercent', type: 'number' },
      ],
    },
    { name: 'replacedStreamUID', type: 'text' },
    { name: 'cloudflare', type: 'json' },
  ],
  labels: { plural: 'Legacy videos', singular: 'Legacy video' },
  timestamps: true,
  // As payload-cf-stream had it (Payload 4 would otherwise add version tables).
  versions: false,
})

export type MigrateFromCfStreamOptions = {
  /** Documents read per query. Default 100. */
  batchSize?: number
  /** Count what would change without writing. */
  dryRun?: boolean
  /** The old collection. Default `cf-stream-videos`. */
  from?: string
  payload: Payload
  /** Provider id written on every document. Default `cloudflare`. */
  provider?: string
  req?: PayloadRequest
  /** The new collection. Default: the plugin's collection (`videos`). Same as `from` to migrate in place. */
  to?: string
}

export type MigrateFromCfStreamResult = {
  dryRun: boolean
  /** Copy mode: old document id → new document id, for documents copied in this run. */
  idMap: Record<string, number | string>
  /** Documents migrated (or, in a dry run, that would be). */
  migrated: number
  mode: 'copy' | 'in-place'
  /** Documents already migrated, or with no video to migrate. */
  skipped: number
  /** Documents read. */
  total: number
}

const fail = (message: string): never => {
  throw new Error(`[payload-video-streaming] migrateFromCfStream: ${message}`)
}

const hasField = (fields: Field[], name: string): boolean =>
  fields.some((f) => ('name' in f && f.name === name) || ('fields' in f && Array.isArray(f.fields) && hasField(f.fields as Field[], name)))

/**
 * Migrates `payload-cf-stream` documents to the `payload-video-streaming` schema (see the module docs
 * for the copy and in-place modes). Never calls Cloudflare.
 */
export const migrateFromCfStream = async ({
  batchSize = 100,
  dryRun = false,
  from = CF_STREAM_LEGACY_SLUG,
  payload,
  provider = 'cloudflare',
  req: reqArg,
  to: toArg,
}: MigrateFromCfStreamOptions): Promise<MigrateFromCfStreamResult> => {
  const service = (payload.config.custom as Record<string, unknown> | undefined)?.[SERVICE_KEY] as
    | undefined
    | { collectionSlug?: string }
  const to = toArg ?? service?.collectionSlug ?? 'videos'
  const mode = from === to ? 'in-place' : 'copy'
  const collections = payload.collections as Record<string, { config: CollectionConfig } | undefined>
  const source = collections[from]
  const target = collections[to]
  if (!source) {
    fail(
      mode === 'copy'
        ? `collection "${from}" is not in your config. Add \`cfStreamLegacyCollection()\` to \`collections\` while migrating.`
        : `collection "${from}" is not in your config.`,
    )
  }
  if (!target) {
    fail(`collection "${to}" is not in your config. Is videoPlugin() installed?`)
  }
  if (!hasField(source!.config.fields, 'streamUID')) {
    fail(
      mode === 'in-place'
        ? `"${from}" has no legacy fields. Add \`cfStreamLegacyFields()\` to it with \`collection.override\` while migrating.`
        : `"${from}" doesn't look like a payload-cf-stream collection (no \`streamUID\` field).`,
    )
  }
  if (!hasField(target!.config.fields, 'assetId')) {
    fail(`"${to}" is not a payload-video-streaming collection (no \`assetId\` field).`)
  }

  const req = reqArg ?? (await createLocalRequest(payload))
  const context = { [SKIP_SYNC_CONTEXT_KEY]: true }
  const result: MigrateFromCfStreamResult = { dryRun, idMap: {}, migrated: 0, mode, skipped: 0, total: 0 }

  for (let page = 1; ; page++) {
    const batch = await payload.find({
      collection: from as never,
      depth: 0,
      limit: batchSize,
      overrideAccess: true,
      page,
      req,
      sort: 'id',
    })
    for (const raw of batch.docs as unknown as (LegacyCfStreamDoc & Partial<VideoDoc>)[]) {
      result.total++
      if (!raw.streamUID) {
        result.skipped++
        continue
      }
      if (mode === 'in-place') {
        if (raw.assetId) {
          result.skipped++
          continue
        }
        if (!dryRun) {
          await payload.update({
            id: raw.id,
            collection: to as never,
            context,
            data: mapCfStreamFields(raw, provider) as never,
            depth: 0,
            overrideAccess: true,
            req,
          })
        }
        result.migrated++
        continue
      }
      const { totalDocs } = await payload.count({
        collection: to as never,
        overrideAccess: true,
        req,
        where: { and: [{ provider: { equals: provider } }, { assetId: { equals: raw.streamUID } }] },
      })
      if (totalDocs > 0) {
        result.skipped++
        continue
      }
      if (!dryRun) {
        const created = await payload.create({
          collection: to as never,
          context,
          data: mapCfStreamDoc(raw, provider) as never,
          depth: 0,
          overrideAccess: true,
          req,
        })
        result.idMap[String(raw.id)] = (created as unknown as { id: number | string }).id
      }
      result.migrated++
    }
    if (!batch.hasNextPage) {
      return result
    }
  }
}
