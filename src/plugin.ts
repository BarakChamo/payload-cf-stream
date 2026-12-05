import type { Access, CollectionAfterReadHook, CollectionConfig, Config, Plugin, TaskConfig, Where } from 'payload'

import { deepMergeSimple } from 'payload/shared'

import type { SyncPendingResult, VideoPluginOptions } from './types.js'

/** Output of the orphan cleanup jobs task (the orphans themselves are logged). */
type CleanupOrphansSummary = { deleted: number; dryRun: boolean; failed: number; found: number; recent: number; scanned: number }

import { videoBlock } from './blocks.js'
import { buildVideosCollection } from './collection.js'
import { embeddedVideoIds } from './fields.js'
import { resolveOptions } from './options.js'
import { SERVICE_KEY, VideoService } from './service.js'
import { translations } from './translations/index.js'
import { buildWatermarksCollection } from './watermarks.js'

/**
 * Video streaming for Payload CMS (v3 and v4).
 *
 * Adds a videos collection whose documents are backed by a video provider (Cloudflare Stream, …), with
 * browser-direct (and resumable) uploads, playback URLs, signed tokens, webhooks, captions and downloads.
 */
export const videoPlugin =
  (pluginOptions: VideoPluginOptions): Plugin =>
  (incomingConfig: Config): Config => {
    const options = resolveOptions(pluginOptions, { adminUserSlug: incomingConfig.admin?.user })
    const enabled = !pluginOptions.disabled
    const service = new VideoService(options)

    const config: Config = { ...incomingConfig, i18n: withTranslations(incomingConfig.i18n) }
    const collections = [...(config.collections ?? [])]
    if (collections.some((c) => c.slug === options.collectionSlug)) {
      throw new Error(
        `[payload-video-streaming] a collection with slug "${options.collectionSlug}" already exists. Set \`collection.slug\` to use a different slug.`,
      )
    }

    let collection = buildVideosCollection(service, enabled)
    if (pluginOptions.collection?.access) {
      collection = { ...collection, access: { ...collection.access, ...pluginOptions.collection.access } }
    }
    if (pluginOptions.collection?.override) {
      collection = pluginOptions.collection.override(collection)
    }
    if (enabled && options.playback.embedded) {
      collection = withEmbeddedReads(collection, options)
    }
    collections.push(collection)
    // Registered even when disabled, like the videos collection: it's part of the schema.
    if (options.watermarks) {
      if (collections.some((c) => c.slug === options.watermarks!.slug)) {
        throw new Error(
          `[payload-video-streaming] a collection with slug "${options.watermarks.slug}" already exists. Set \`watermarks.slug\` to use a different slug.`,
        )
      }
      collections.push(buildWatermarksCollection(service, options.watermarks, enabled))
    }
    config.collections = collections

    if (pluginOptions.videoBlock) {
      const block = videoBlock({
        ...(pluginOptions.videoBlock === true ? {} : pluginOptions.videoBlock),
        collectionSlug: options.collectionSlug,
      })
      if ((config.blocks ?? []).some((b) => b.slug === block.slug)) {
        throw new Error(
          `[payload-video-streaming] a block with slug "${block.slug}" already exists in \`config.blocks\`. Set \`videoBlock.slug\` to use a different slug.`,
        )
      }
      config.blocks = [...(config.blocks ?? []), block]
    }

    if (enabled) {
      config.custom = { ...(config.custom ?? {}), [SERVICE_KEY]: service }
    }

    const task = options.syncPendingTask
    // Registered even when disabled: the task slug is part of the jobs collection's schema.
    if (task) {
      const syncTask: TaskConfig<{ input: object; output: SyncPendingResult }> = {
        slug: task.slug,
        handler: async ({ req }) => ({
          output: enabled ? await service.syncPending({ limit: task.batchSize, req }) : { checked: 0, failed: 0, missing: 0 },
        }),
        label: 'Videos: sync pending videos',
        retries: 0,
        ...(enabled && task.schedule ? { schedule: task.schedule } : {}),
      }
      config.jobs = { ...config.jobs, tasks: [...(config.jobs?.tasks ?? []), syncTask as unknown as TaskConfig] }
    }
    const orphanTask = options.orphans.task
    if (orphanTask) {
      const cleanupTask: TaskConfig<{ input: object; output: CleanupOrphansSummary }> = {
        slug: orphanTask.slug,
        handler: async ({ req }) => {
          if (!enabled) {
            return { output: { deleted: 0, dryRun: orphanTask.dryRun, failed: 0, found: 0, recent: 0, scanned: 0 } }
          }
          const { orphans, ...result } = await service.cleanupOrphans({ dryRun: orphanTask.dryRun, req })
          for (const o of orphans) {
            req.payload.logger.info(
              `[payload-video-streaming] orphan ${o.provider}:${o.assetId} "${o.title ?? ''}" (${o.reason}): ${o.deleted ? 'deleted' : o.deleteError ? `delete failed: ${o.deleteError}` : 'would be deleted'}`,
            )
          }
          return {
            output: { deleted: result.deleted, dryRun: result.dryRun, failed: result.failed, found: orphans.length, recent: result.recent, scanned: result.scanned },
          }
        },
        label: 'Videos: clean up orphaned provider videos',
        retries: 0,
        ...(enabled && orphanTask.schedule ? { schedule: orphanTask.schedule } : {}),
      }
      config.jobs = { ...config.jobs, tasks: [...(config.jobs?.tasks ?? []), cleanupTask as unknown as TaskConfig] }
    }

    for (const scheduled of [task, orphanTask]) {
      if (enabled && scheduled?.autoRun && scheduled.cron && config.jobs) {
        const jobs = config.jobs
        const entry = { cron: scheduled.cron, queue: scheduled.queue }
        const existing = jobs.autoRun
        jobs.autoRun =
          typeof existing === 'function' ? async (payload) => [...(await existing(payload)), entry] : [...(existing ?? []), entry]
      }
    }

    const sourceCollection = options.audioTracks.sourceCollection
    if (enabled && sourceCollection) {
      // Checked when Payload starts, once every plugin has added its collections.
      const onInit = config.onInit
      config.onInit = async (payload) => {
        const collection = (payload.collections as Record<string, { config: { upload?: unknown } } | undefined>)[sourceCollection]
        if (!collection?.config.upload) {
          throw new Error(`[payload-video-streaming] \`audioTracks.sourceCollection\` must be an upload collection, but "${sourceCollection}" isn't one`)
        }
        await onInit?.(payload)
      }
    }

    return config
  }

/**
 * Adds the plugin's admin strings to `i18n.translations`. The config's own translations are merged
 * over them, so users can override strings or add languages.
 */
export const withTranslations = (i18n: Config['i18n']): NonNullable<Config['i18n']> => ({
  ...i18n,
  translations: deepMergeSimple(translations, (i18n?.translations ?? {}) as typeof translations) as NonNullable<Config['i18n']>['translations'],
})

/**
 * The fields visitors get on a video they can read only because it's embedded: what a player needs.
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

/**
 * Wraps the videos collection's read access: whatever it allows, plus the videos that documents read
 * in the same request embed (see `videoField()`), unless they're restricted (signed playback, or not
 * approved with `moderation`). Payload's default (logged-in users) applies when no access is set.
 */
const withEmbeddedReads = (
  collection: CollectionConfig,
  options: ReturnType<typeof resolveOptions>,
): CollectionConfig => {
  const original: Access = collection.access?.read ?? (({ req }) => Boolean(req.user))
  const unrestricted: Where[] = [{ or: [{ signedPlayback: { equals: false } }, { signedPlayback: { exists: false } }] }]
  if (options.moderation) {
    const field = options.moderation.field
    unrestricted.push({ or: [{ [field]: { equals: 'approved' } }, { [field]: { exists: false } }] })
  }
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
    return base && typeof base === 'object' ? { or: [base, embedded] } : embedded
  }

  // Whether the collection's own read access allows a video (memoized per request).
  const baseAllows = async (req: Parameters<Access>[0]['req'], id: number | string): Promise<boolean> => {
    const cache = (req.context[BASE_ACCESS_KEY] ??= new Map<string, Promise<boolean>>()) as Map<string, Promise<boolean>>
    const key = `${collection.slug}:${String(id)}`
    let result = cache.get(key)
    if (!result) {
      result = (async () => {
        const base = await original({ id, req } as unknown as Parameters<Access>[0])
        if (base === true || !base) {
          return Boolean(base)
        }
        const { totalDocs } = await req.payload.count({
          collection: collection.slug as never,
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

  const keep = new Set<string>([...EMBEDDED_VIDEO_FIELDS, ...options.playback.embeddedFields])
  const trimEmbedded: CollectionAfterReadHook = async ({ doc, req }) => {
    if (!doc || !embeddedVideoIds(req, collection.slug).some((id) => String(id) === String(doc.id))) {
      return doc
    }
    if (await baseAllows(req, doc.id)) {
      return doc
    }
    return Object.fromEntries(Object.entries(doc as Record<string, unknown>).filter(([key]) => keep.has(key)))
  }

  return {
    ...collection,
    access: { ...collection.access, read },
    hooks: { ...collection.hooks, afterRead: [...(collection.hooks?.afterRead ?? []), trimEmbedded] },
  }
}
