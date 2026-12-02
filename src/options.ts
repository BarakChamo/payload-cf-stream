import type { ResolvedVideoOptions, VideoPluginOptions } from './types.js'

import { ProviderRegistry } from './core/registry.js'

export const DEFAULT_COLLECTION_SLUG = 'videos'

/** Signed tokens never live longer than this, whatever the providers allow. */
const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60

const fail = (message: string): never => {
  throw new Error(`[payload-video-streaming] ${message}`)
}

/** Validates options and fills defaults. Throws descriptive errors for misconfiguration. */
export const resolveOptions = (options: VideoPluginOptions): ResolvedVideoOptions => {
  if (!options || typeof options !== 'object') {
    fail('options are required')
  }
  const providers = options.providers ?? []
  if (!Array.isArray(providers)) {
    fail('`providers` must be an array, e.g. `providers: [cloudflareStream({ … })]`')
  }
  if (!options.disabled && providers.length === 0) {
    fail(
      '`providers` is required: pass at least one provider, e.g. `providers: [cloudflareStream({ … })]` from ' +
        '"payload-video-streaming/cloudflare". Pass `disabled: true` to turn the plugin off.',
    )
  }
  // Validates every provider, duplicate ids and `defaultProvider`.
  new ProviderRegistry(providers, options.defaultProvider)

  const slug = options.collection?.slug ?? DEFAULT_COLLECTION_SLUG
  if (!/^[a-z0-9-_]+$/i.test(slug)) {
    fail(`invalid collection slug "${slug}"`)
  }

  const maxTokenTtlSeconds = Math.min(MAX_TOKEN_TTL_SECONDS, ...providers.map((p) => p.maxTokenTtlSeconds ?? MAX_TOKEN_TTL_SECONDS))
  const expiresIn = options.playback?.expiresIn ?? Math.min(3600, maxTokenTtlSeconds)
  if (!(expiresIn > 0 && expiresIn <= maxTokenTtlSeconds)) {
    fail(`\`playback.expiresIn\` must be between 1 and ${maxTokenTtlSeconds} seconds`)
  }

  const thumbnailTime = options.upload?.thumbnailTime
  if (thumbnailTime !== undefined && !(Number.isFinite(thumbnailTime) && thumbnailTime >= 0)) {
    fail('`upload.thumbnailTime` must be a number of seconds (0 or more)')
  }

  const coverDurationOption = options.playback?.coverDuration ?? true
  const coverDuration =
    coverDurationOption === false
      ? false
      : {
          factor: (coverDurationOption === true ? undefined : coverDurationOption.factor) ?? 2,
          marginSeconds: (coverDurationOption === true ? undefined : coverDurationOption.marginSeconds) ?? 600,
        }
  if (coverDuration && !(coverDuration.factor >= 1 && coverDuration.marginSeconds >= 0)) {
    fail('`playback.coverDuration` needs `factor >= 1` and `marginSeconds >= 0`')
  }

  const taskOption = options.syncPendingTask
  const taskConfig = typeof taskOption === 'object' ? taskOption : {}
  const batchSize = taskConfig.batchSize ?? 50
  if (taskOption && !(Number.isInteger(batchSize) && batchSize >= 1)) {
    fail('`syncPendingTask.batchSize` must be a positive integer')
  }
  const cron = taskConfig.cron?.trim() || undefined
  if (taskOption && cron && ![5, 6].includes(cron.split(/\s+/).length)) {
    fail('`syncPendingTask.cron` must be a cron expression with 5 fields (or 6 with seconds)')
  }
  const queue = taskConfig.queue?.trim() || 'videos'
  const syncPendingTask = taskOption
    ? {
        autoRun: Boolean(cron) && taskConfig.autoRun !== false,
        batchSize,
        cron,
        queue,
        schedule: taskConfig.schedule ?? (cron ? [{ cron, queue }] : undefined),
        slug: taskConfig.slug || 'videoSyncPending',
      }
    : undefined

  return {
    access: options.access ?? {},
    collection: options.collection,
    collectionSlug: slug,
    defaultProvider: options.defaultProvider,
    deleteFromProvider: options.deleteFromProvider ?? true,
    playback: {
      coverDuration,
      expiresIn,
      maxTokenTtlSeconds,
      populateOnRead: options.playback?.populateOnRead ?? true,
    },
    providers,
    syncPendingTask,
    upload: {
      creator: options.upload?.creator,
      signedPlayback: options.upload?.signedPlayback ?? false,
      thumbnailTime,
    },
  }
}
