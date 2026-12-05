import type { TaskConfig } from 'payload'

import type { ResolvedVideoOptions, ResolvedWatermarks, VideoPluginOptions } from './types.js'

import { DEFAULT_WATERMARKS_SLUG } from './types.js'
import { STATS_ADMIN_SECTIONS, STATS_RANGES } from './core/stats.js'

import { ProviderRegistry } from './core/registry.js'

export const DEFAULT_COLLECTION_SLUG = 'videos'

/** Signed tokens never live longer than this, whatever the providers allow. */
const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60

const fail = (message: string): never => {
  throw new Error(`[payload-video-streaming] ${message}`)
}

const FIELD_NAME_RE = /^[a-z_][a-z0-9_]*$/i

type TaskOption = { autoRun?: boolean; cron?: string; queue?: string; schedule?: TaskConfig['schedule']; slug?: string }

/** The schedule settings shared by the plugin's jobs tasks (`syncPendingTask`, `orphans.task`). */
const resolveTask = (name: string, config: TaskOption, defaultSlug: string) => {
  const cron = config.cron?.trim() || undefined
  if (cron && ![5, 6].includes(cron.split(/\s+/).length)) {
    fail(`\`${name}.cron\` must be a cron expression with 5 fields (or 6 with seconds)`)
  }
  const queue = config.queue?.trim() || 'videos'
  return {
    autoRun: Boolean(cron) && config.autoRun !== false,
    cron,
    queue,
    schedule: config.schedule ?? (cron ? [{ cron, queue }] : undefined),
    slug: config.slug || defaultSlug,
  }
}

/**
 * Validates options and fills defaults. Throws descriptive errors for misconfiguration.
 * @param context.adminUserSlug the config's `admin.user`, the default owner and moderator collection.
 */
export const resolveOptions = (
  options: VideoPluginOptions,
  context: { adminUserSlug?: string } = {},
): ResolvedVideoOptions => {
  if (!options || typeof options !== 'object') {
    fail('options are required')
  }
  const providers = options.providers ?? []
  if (!Array.isArray(providers)) {
    fail('`providers` must be an array, e.g. `providers: [cloudflareStream({ … })]`')
  }
  const statsOptions = options.stats === false ? undefined : options.stats
  const cacheSeconds = statsOptions?.cacheSeconds
  if (cacheSeconds !== undefined && !(cacheSeconds >= 0)) {
    fail('`stats.cacheSeconds` must be 0 or more')
  }
  if (statsOptions?.defaultRange && !(statsOptions.defaultRange in STATS_RANGES)) {
    fail(`\`stats.defaultRange\` must be one of ${Object.keys(STATS_RANGES).join(', ')}`)
  }
  const adminOptions = statsOptions?.admin === false ? undefined : statsOptions?.admin
  for (const section of adminOptions?.sections ?? []) {
    if (!(STATS_ADMIN_SECTIONS as readonly string[]).includes(section)) {
      fail(`\`stats.admin.sections\` has an unknown section "${section}" (use ${STATS_ADMIN_SECTIONS.join(', ')})`)
    }
  }
  for (const id of statsOptions?.providers ?? []) {
    if (!providers.some((p) => p.id === id)) {
      fail(`\`stats.providers\` names an unknown provider "${id}"`)
    }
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
  const syncPendingTask = taskOption ? { ...resolveTask('syncPendingTask', taskConfig, 'videoSyncPending'), batchSize } : undefined

  const orphanOptions = options.orphans ?? {}
  const olderThanDays = orphanOptions.olderThanDays ?? 7
  if (!(Number.isFinite(olderThanDays) && olderThanDays >= 0)) {
    fail('`orphans.olderThanDays` must be a number of days (0 or more)')
  }
  const orphanCreator = orphanOptions.creator
  if (orphanCreator !== undefined && orphanCreator !== false && (typeof orphanCreator !== 'string' || !orphanCreator.trim())) {
    fail('`orphans.creator` must be a non-empty string, or `false` to consider every video')
  }
  const orphanTaskOption = orphanOptions.task
  const orphanTaskConfig = typeof orphanTaskOption === 'object' ? orphanTaskOption : {}
  const orphans: ResolvedVideoOptions['orphans'] = {
    ...(orphanCreator !== undefined ? { creator: orphanCreator } : {}),
    olderThanDays,
    ...(orphanTaskOption
      ? { task: { ...resolveTask('orphans.task', orphanTaskConfig, 'videoCleanupOrphans'), dryRun: orphanTaskConfig.dryRun !== false } }
      : {}),
  }

  const adminUserSlug = context.adminUserSlug || 'users'
  const isAdminUser = ({ req }: { req: { user?: null | { collection?: string } } }) =>
    Boolean(req.user) && (!req.user!.collection || req.user!.collection === adminUserSlug)

  const ownershipOption = options.ownership
  const ownershipConfig = typeof ownershipOption === 'object' ? ownershipOption : {}
  const ownership: ResolvedVideoOptions['ownership'] = ownershipOption
    ? {
        canAssign: ownershipConfig.canAssign ?? (() => false),
        field: ownershipConfig.field ?? 'owner',
        relationTo: ownershipConfig.relationTo ?? adminUserSlug,
      }
    : undefined

  const moderationOption = options.moderation
  const moderationConfig = typeof moderationOption === 'object' ? moderationOption : {}
  const moderation: ResolvedVideoOptions['moderation'] = moderationOption
    ? {
        canModerate: moderationConfig.canModerate ?? isAdminUser,
        defaultStatus: moderationConfig.defaultStatus ?? (({ canModerate }) => (canModerate ? 'approved' : 'pending')),
        field: moderationConfig.field ?? 'moderation',
      }
    : undefined

  for (const [name, field] of [
    ['ownership.field', ownership?.field],
    ['moderation.field', moderation?.field],
  ] as const) {
    if (field !== undefined && !FIELD_NAME_RE.test(field)) {
      fail(`\`${name}\` must be a plain field name, got "${field}"`)
    }
  }
  if (ownership && moderation && ownership.field === moderation.field) {
    fail('`ownership.field` and `moderation.field` must differ')
  }

  const { allowedTypes, maxDurationSeconds, maxFileSize, validate } = options.upload ?? {}
  if (maxFileSize !== undefined && !(Number.isFinite(maxFileSize) && maxFileSize > 0)) {
    fail('`upload.maxFileSize` must be a positive number of bytes')
  }
  if (maxDurationSeconds !== undefined && !(Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0)) {
    fail('`upload.maxDurationSeconds` must be a positive number of seconds')
  }
  if (allowedTypes !== undefined && (!Array.isArray(allowedTypes) || allowedTypes.some((t) => typeof t !== 'string' || !t.trim()))) {
    fail('`upload.allowedTypes` must be a list of MIME types (`video/mp4`, `video/*`) or extensions (`.mp4`)')
  }
  if (validate !== undefined && typeof validate !== 'function') {
    fail('`upload.validate` must be a function')
  }
  const watermarksOption = options.watermarks
  let watermarks: ResolvedWatermarks | undefined
  if (watermarksOption) {
    const config = watermarksOption === true ? {} : watermarksOption
    if (typeof config !== 'object') {
      fail('`watermarks` must be true, false or an object')
    }
    const watermarksSlug = config.slug ?? DEFAULT_WATERMARKS_SLUG
    if (!/^[a-z0-9-_]+$/i.test(watermarksSlug)) {
      fail(`invalid \`watermarks.slug\` "${watermarksSlug}"`)
    }
    if (watermarksSlug === slug) {
      fail('`watermarks.slug` must differ from the videos collection slug')
    }
    if (config.default !== undefined && (typeof config.default !== 'string' || !config.default.trim())) {
      fail('`watermarks.default` must be the name of a watermark')
    }
    if (config.imageCollection !== undefined && (typeof config.imageCollection !== 'string' || !config.imageCollection)) {
      fail('`watermarks.imageCollection` must be the slug of an upload collection')
    }
    if (config.override !== undefined && typeof config.override !== 'function') {
      fail('`watermarks.override` must be a function')
    }
    watermarks = {
      access: config.access,
      adminGroup: config.adminGroup ?? options.collection?.adminGroup,
      default: config.default?.trim(),
      imageCollection: config.imageCollection ?? (options.poster?.imageCollection || undefined),
      override: config.override,
      slug: watermarksSlug,
    }
  }

  for (const [name, hook] of Object.entries(options.hooks ?? {})) {
    if (hook !== undefined && typeof hook !== 'function') {
      fail(`\`hooks.${name}\` must be a function`)
    }
  }

  const audioOptions = options.audioTracks || undefined
  const sourceCollection = audioOptions?.sourceCollection
  if (sourceCollection !== undefined && (typeof sourceCollection !== 'string' || !/^[a-z0-9-_]+$/i.test(sourceCollection))) {
    fail('`audioTracks.sourceCollection` must be the slug of an upload collection, e.g. `media`')
  }
  if (audioOptions?.sourceUrl !== undefined && typeof audioOptions.sourceUrl !== 'function') {
    fail('`audioTracks.sourceUrl` must be a function')
  }

  return {
    access: options.access ?? {},
    audioTracks: {
      enabled: options.audioTracks !== false,
      ...(sourceCollection ? { sourceCollection } : {}),
      ...(audioOptions?.sourceUrl ? { sourceUrl: audioOptions.sourceUrl } : {}),
    },
    collection: options.collection,
    collectionSlug: slug,
    defaultProvider: options.defaultProvider,
    deleteFromProvider: options.deleteFromProvider ?? true,
    hooks: options.hooks ?? {},
    poster: { imageCollection: options.poster?.imageCollection || undefined },
    stats: {
      admin:
        statsOptions?.admin === false
          ? false
          : { collapsed: adminOptions?.collapsed ?? false, sections: adminOptions?.sections ?? [...STATS_ADMIN_SECTIONS] },
      cacheSeconds: statsOptions?.cacheSeconds ?? 900,
      defaultRange: statsOptions?.defaultRange ?? '30d',
      enabled: options.stats !== false,
      ...(statsOptions?.providers ? { providers: statsOptions.providers } : {}),
    },
    moderation,
    orphans,
    ownership,
    playback: {
      coverDuration,
      expiresIn,
      maxTokenTtlSeconds,
      embedded: options.playback?.embedded ?? true,
      embeddedFields: options.playback?.embeddedFields ?? [],
      populateOnRead: options.playback?.populateOnRead ?? true,
    },
    providers,
    syncPendingTask,
    upload: {
      allowedTypes: allowedTypes?.map((t) => t.trim().toLowerCase()),
      creator: options.upload?.creator,
      maxDurationSeconds,
      maxFileSize,
      signedPlayback: options.upload?.signedPlayback ?? false,
      thumbnailTime,
      validate,
    },
    watermarks,
  }
}
