import type { CFStreamPluginOptions, ResolvedCFStreamOptions } from './types.js'

import { BASIC_UPLOAD_MAX_BYTES } from './cloudflare/client.js'
import { MAX_TOKEN_TTL_SECONDS } from './cloudflare/signing.js'
import { normalizeTusChunkSize, TUS_DEFAULT_CHUNK_SIZE } from './cloudflare/tus.js'

export const DEFAULT_COLLECTION_SLUG = 'cf-stream-videos'

const fail = (message: string): never => {
  throw new Error(`[payload-cf-stream] ${message}`)
}

/** Validates options and fills defaults. Throws descriptive errors for misconfiguration. */
export const resolveOptions = (options: CFStreamPluginOptions): ResolvedCFStreamOptions => {
  if (!options || typeof options !== 'object') {
    fail('options are required')
  }
  if (!options.disabled) {
    if (!options.accountId) {
      fail('`accountId` is required (your Cloudflare account id). Pass `disabled: true` to turn the plugin off.')
    }
    if (!options.apiToken) {
      fail('`apiToken` is required (an API token with Account > Stream > Edit permission).')
    }
  }

  const slug = options.collection?.slug ?? DEFAULT_COLLECTION_SLUG
  if (!/^[a-z0-9-_]+$/i.test(slug)) {
    fail(`invalid collection slug "${slug}"`)
  }

  const maxDurationSeconds = options.upload?.maxDurationSeconds ?? 3600
  if (!(maxDurationSeconds >= 1 && maxDurationSeconds <= 36000)) {
    fail('`upload.maxDurationSeconds` must be between 1 and 36000')
  }

  const directUploadMaxBytes = options.upload?.directUploadMaxBytes ?? BASIC_UPLOAD_MAX_BYTES
  if (!(directUploadMaxBytes >= 0 && directUploadMaxBytes <= BASIC_UPLOAD_MAX_BYTES)) {
    fail(`\`upload.directUploadMaxBytes\` must be between 0 and ${BASIC_UPLOAD_MAX_BYTES}`)
  }

  const expiresIn = options.playback?.expiresIn ?? 3600
  if (!(expiresIn > 0 && expiresIn <= MAX_TOKEN_TTL_SECONDS)) {
    fail(`\`playback.expiresIn\` must be between 1 and ${MAX_TOKEN_TTL_SECONDS} seconds`)
  }

  if (options.signingKey) {
    if (!options.signingKey.keyId) {
      fail('`signingKey.keyId` is required')
    }
    if (!options.signingKey.pem && !options.signingKey.jwk) {
      fail('`signingKey` requires `pem` or `jwk`')
    }
  }

  const thumbnailTimestampPct = options.upload?.thumbnailTimestampPct
  if (thumbnailTimestampPct !== undefined && !(thumbnailTimestampPct >= 0 && thumbnailTimestampPct <= 1)) {
    fail('`upload.thumbnailTimestampPct` must be between 0 and 1')
  }
  const scheduledDeletionDays = options.upload?.scheduledDeletionDays
  if (scheduledDeletionDays !== undefined && !(scheduledDeletionDays >= 1)) {
    fail('`upload.scheduledDeletionDays` must be a positive number of days')
  }
  for (const [key, value] of [
    ['apiBaseUrl', options.apiBaseUrl],
    ['deliveryBaseUrl', options.deliveryBaseUrl],
  ] as const) {
    if (value) {
      try {
        new URL(value)
      } catch {
        fail(`\`${key}\` must be an absolute URL`)
      }
    }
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
  const accessRules = options.playback?.accessRules
  if (accessRules && accessRules.length > 5) {
    fail('`playback.accessRules` supports at most 5 rules')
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
  const queue = taskConfig.queue?.trim() || 'cf-stream'
  const syncPendingTask = taskOption
    ? {
        autoRun: Boolean(cron) && taskConfig.autoRun !== false,
        batchSize,
        cron,
        queue,
        schedule: taskConfig.schedule ?? (cron ? [{ cron, queue }] : undefined),
        slug: taskConfig.slug || 'cfStreamSyncPending',
      }
    : undefined

  return {
    access: options.access ?? {},
    accountId: options.accountId,
    apiBaseUrl: options.apiBaseUrl,
    apiToken: options.apiToken,
    collection: options.collection,
    collectionSlug: slug,
    customerCode: options.customerCode?.trim() || undefined,
    deliveryBaseUrl: options.deliveryBaseUrl?.trim().replace(/\/+$/, '') || undefined,
    deleteFromCloudflare: options.deleteFromCloudflare ?? true,
    fetch: options.fetch,
    playback: {
      accessRules,
      coverDuration,
      expiresIn,
      iframe: options.playback?.iframe,
      populateOnRead: options.playback?.populateOnRead ?? true,
      thumbnail: options.playback?.thumbnail,
    },
    signingKey: options.signingKey,
    syncPendingTask,
    upload: {
      allowedOrigins: options.upload?.allowedOrigins ?? [],
      creator: options.upload?.creator,
      directUploadMaxBytes,
      expiryMinutes: options.upload?.expiryMinutes ?? 360,
      maxDurationSeconds,
      requireSignedURLs: options.upload?.requireSignedURLs ?? false,
      scheduledDeletionDays,
      thumbnailTimestampPct,
      watermarkUID: options.upload?.watermarkUID || undefined,
      tusChunkSize: normalizeTusChunkSize(options.upload?.tusChunkSize ?? TUS_DEFAULT_CHUNK_SIZE),
    },
    webhook: {
      secret: options.webhook?.secret || undefined,
      toleranceSeconds: options.webhook?.toleranceSeconds ?? 300,
    },
  }
}

const envBool = (value: string | undefined): boolean | undefined =>
  value === undefined || value === '' ? undefined : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())

const envNumber = (value: string | undefined): number | undefined => {
  if (value === undefined || value === '') {
    return undefined
  }
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/**
 * Builds plugin options from environment variables. Anything passed in `overrides` wins.
 *
 * | Variable | Option |
 * | --- | --- |
 * | `CLOUDFLARE_ACCOUNT_ID` | `accountId` |
 * | `CLOUDFLARE_STREAM_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) | `apiToken` |
 * | `CLOUDFLARE_STREAM_API_BASE_URL` | `apiBaseUrl` |
 * | `CLOUDFLARE_STREAM_CUSTOMER_CODE` | `customerCode` |
 * | `CLOUDFLARE_STREAM_DELIVERY_BASE_URL` | `deliveryBaseUrl` |
 * | `CLOUDFLARE_STREAM_WEBHOOK_SECRET` | `webhook.secret` |
 * | `CLOUDFLARE_STREAM_SYNC_CRON` | `syncPendingTask.cron` |
 * | `CLOUDFLARE_STREAM_SIGNING_KEY_ID` + `_PEM` or `_JWK` | `signingKey` |
 * | `CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS` | `upload.requireSignedURLs` |
 * | `CLOUDFLARE_STREAM_MAX_DURATION_SECONDS` | `upload.maxDurationSeconds` |
 * | `CLOUDFLARE_STREAM_ALLOWED_ORIGINS` (comma separated) | `upload.allowedOrigins` |
 * | `CLOUDFLARE_STREAM_WATERMARK_UID` | `upload.watermarkUID` |
 * | `CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS` | `playback.expiresIn` |
 */
export const cfStreamOptionsFromEnv = (
  overrides: Partial<CFStreamPluginOptions> = {},
  env: Record<string, string | undefined> = process.env,
): CFStreamPluginOptions => {
  const keyId = env.CLOUDFLARE_STREAM_SIGNING_KEY_ID
  const pem = env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM
  const jwk = env.CLOUDFLARE_STREAM_SIGNING_KEY_JWK
  const origins = env.CLOUDFLARE_STREAM_ALLOWED_ORIGINS?.split(',').map((o) => o.trim()).filter(Boolean)
  const fromEnv: CFStreamPluginOptions = {
    accountId: env.CLOUDFLARE_ACCOUNT_ID ?? '',
    apiBaseUrl: env.CLOUDFLARE_STREAM_API_BASE_URL || undefined,
    apiToken: env.CLOUDFLARE_STREAM_API_TOKEN || env.CLOUDFLARE_API_TOKEN || '',
    customerCode: env.CLOUDFLARE_STREAM_CUSTOMER_CODE || undefined,
    deliveryBaseUrl: env.CLOUDFLARE_STREAM_DELIVERY_BASE_URL || undefined,
    playback: { expiresIn: envNumber(env.CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS) },
    signingKey: keyId && (pem || jwk) ? { jwk: jwk || undefined, keyId, pem: pem || undefined } : undefined,
    upload: {
      allowedOrigins: origins,
      maxDurationSeconds: envNumber(env.CLOUDFLARE_STREAM_MAX_DURATION_SECONDS),
      requireSignedURLs: envBool(env.CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS),
      watermarkUID: env.CLOUDFLARE_STREAM_WATERMARK_UID || undefined,
    },
    syncPendingTask: env.CLOUDFLARE_STREAM_SYNC_CRON ? { cron: env.CLOUDFLARE_STREAM_SYNC_CRON } : undefined,
    webhook: env.CLOUDFLARE_STREAM_WEBHOOK_SECRET ? { secret: env.CLOUDFLARE_STREAM_WEBHOOK_SECRET } : undefined,
  }
  const stripUndefined = <T extends object>(o: T | undefined): Partial<T> =>
    Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>
  return {
    ...stripUndefined(fromEnv),
    ...overrides,
    playback: { ...stripUndefined(fromEnv.playback), ...overrides.playback },
    upload: { ...stripUndefined(fromEnv.upload), ...overrides.upload },
    webhook: overrides.webhook ?? fromEnv.webhook,
  } as CFStreamPluginOptions
}
