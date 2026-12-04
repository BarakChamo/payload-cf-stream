import type { StreamAccessRule } from './types.js'
import type { IframeOptions, ThumbnailOptions } from './urls.js'

import { BASIC_UPLOAD_MAX_BYTES } from './client.js'
import { MAX_TOKEN_TTL_SECONDS } from './signing.js'
import { normalizeTusChunkSize, TUS_DEFAULT_CHUNK_SIZE } from './tus.js'

export type CloudflareSigningKey = {
  /** JWK (object, JSON or base64 JSON as returned by Cloudflare). */
  jwk?: object | string
  /** Key id returned by `POST /stream/keys`. */
  keyId: string
  /** PEM (raw or base64 as returned by Cloudflare). */
  pem?: string
}

export type CloudflareStreamOptions = {
  /** Cloudflare account id. */
  accountId: string
  /**
   * API token for viewing stats, with the Account > Account Analytics > Read permission. Default:
   * `apiToken` (which then needs that permission too). Env: `CLOUDFLARE_STREAM_ANALYTICS_TOKEN`.
   */
  analyticsToken?: string
  /** Defaults to https://api.cloudflare.com/client/v4. Override for tests or proxies. */
  apiBaseUrl?: string
  /** API token with Account > Stream > Edit permission. */
  apiToken: string
  /**
   * The `XXXX` in `customer-XXXX.cloudflarestream.com`. If omitted it is discovered automatically
   * from Cloudflare API responses and cached. Ignored when `deliveryBaseUrl` is set.
   */
  customerCode?: string
  /**
   * Base URL for playback/delivery URLs, e.g. a custom or regional hostname
   * (`https://video.example.com`). Defaults to `https://customer-<customerCode>.cloudflarestream.com`.
   */
  deliveryBaseUrl?: string
  /** Custom fetch (mainly for tests). */
  fetch?: typeof fetch
  /** Provider id stored on documents. Default `cloudflare`. Set it when you configure two accounts. */
  id?: string
  /** Admin label. Default `Cloudflare Stream`. */
  label?: string
  /** Playback URL defaults. */
  playback?: {
    /** Default access rules embedded in signed tokens (at most 5). */
    accessRules?: StreamAccessRule[]
    /** Default iframe player options. */
    iframe?: IframeOptions
    /** Default thumbnail options. */
    thumbnail?: ThumbnailOptions
  }
  /**
   * Signed playback for every video this provider stores: their URLs only play with a token, which
   * readers get when `access.playback` allows. Videos created under another setting are updated when
   * they next sync (or all at once with `getVideo(payload).applySigning()`). Default false.
   * Env: `CLOUDFLARE_STREAM_SIGNED_PLAYBACK`.
   */
  signedPlayback?: boolean
  /** Self-signing key for signed URLs. Without it, tokens are minted via Cloudflare's /token API. */
  signingKey?: CloudflareSigningKey
  /** Upload defaults. */
  upload?: {
    /** Restrict playback to these hostnames by default. */
    allowedOrigins?: string[]
    /** Files above this size use tus resumable uploads. Default 200MB (Cloudflare's basic upload limit). */
    directUploadMaxBytes?: number
    /** Upload URL validity in minutes. Default 360 (6h). */
    expiryMinutes?: number
    /** Max video duration Cloudflare will accept (storage is reserved for it). Default 3600 (1h). Max 36000. */
    maxDurationSeconds?: number
    /**
     * Automatically delete new videos after this many days (Cloudflare `scheduledDeletion`): 30 to 1096,
     * Cloudflare's limits. Default: never.
     */
    scheduledDeletionDays?: number
    /** tus chunk size in bytes. Default 50MiB (normalised to Cloudflare's constraints). */
    tusChunkSize?: number
    /** Watermark profile uid applied to new uploads. */
    watermarkUID?: string
  }
  /** Webhook verification. Without a secret the provider's webhook endpoint is disabled. */
  webhook?: {
    secret?: string
    /** Max clock skew in seconds. Default 300. */
    toleranceSeconds?: number
  }
}

export type ResolvedCloudflareStreamOptions = {
  accountId: string
  analyticsToken?: string
  apiBaseUrl?: string
  apiToken: string
  customerCode?: string
  deliveryBaseUrl?: string
  fetch?: typeof fetch
  id: string
  label: string
  playback: { accessRules?: StreamAccessRule[]; iframe?: IframeOptions; thumbnail?: ThumbnailOptions }
  signedPlayback?: boolean
  signingKey?: CloudflareSigningKey
  upload: {
    allowedOrigins: string[]
    directUploadMaxBytes: number
    expiryMinutes: number
    maxDurationSeconds: number
    scheduledDeletionDays?: number
    tusChunkSize: number
    watermarkUID?: string
  }
  webhook: { secret?: string; toleranceSeconds: number }
}

const fail = (message: string): never => {
  throw new Error(`[payload-video-streaming] cloudflareStream: ${message}`)
}

/** Validates Cloudflare options and fills defaults. Throws descriptive errors for misconfiguration. */
export const resolveCloudflareOptions = (options: CloudflareStreamOptions): ResolvedCloudflareStreamOptions => {
  if (!options || typeof options !== 'object') {
    fail('options are required')
  }
  if (!options.accountId) {
    fail('`accountId` is required (your Cloudflare account id).')
  }
  if (!options.apiToken) {
    fail('`apiToken` is required (an API token with Account > Stream > Edit permission).')
  }

  const maxDurationSeconds = options.upload?.maxDurationSeconds ?? 3600
  if (!(maxDurationSeconds >= 1 && maxDurationSeconds <= 36000)) {
    fail('`upload.maxDurationSeconds` must be between 1 and 36000')
  }
  const directUploadMaxBytes = options.upload?.directUploadMaxBytes ?? BASIC_UPLOAD_MAX_BYTES
  if (!(directUploadMaxBytes >= 0 && directUploadMaxBytes <= BASIC_UPLOAD_MAX_BYTES)) {
    fail(`\`upload.directUploadMaxBytes\` must be between 0 and ${BASIC_UPLOAD_MAX_BYTES}`)
  }
  if (options.signingKey) {
    if (!options.signingKey.keyId) {
      fail('`signingKey.keyId` is required')
    }
    if (!options.signingKey.pem && !options.signingKey.jwk) {
      fail('`signingKey` requires `pem` or `jwk`')
    }
  }
  const scheduledDeletionDays = options.upload?.scheduledDeletionDays
  if (scheduledDeletionDays !== undefined && !(scheduledDeletionDays >= 30 && scheduledDeletionDays <= 1096)) {
    fail('`upload.scheduledDeletionDays` must be between 30 and 1096 days (Cloudflare rejects uploads otherwise)')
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
  const accessRules = options.playback?.accessRules
  if (accessRules && accessRules.length > 5) {
    fail('`playback.accessRules` supports at most 5 rules')
  }

  return {
    accountId: options.accountId,
    analyticsToken: options.analyticsToken || undefined,
    apiBaseUrl: options.apiBaseUrl,
    apiToken: options.apiToken,
    customerCode: options.customerCode?.trim() || undefined,
    deliveryBaseUrl: options.deliveryBaseUrl?.trim().replace(/\/+$/, '') || undefined,
    fetch: options.fetch,
    id: options.id ?? 'cloudflare',
    label: options.label ?? 'Cloudflare Stream',
    playback: { accessRules, iframe: options.playback?.iframe, thumbnail: options.playback?.thumbnail },
    signedPlayback: options.signedPlayback,
    signingKey: options.signingKey,
    upload: {
      allowedOrigins: options.upload?.allowedOrigins ?? [],
      directUploadMaxBytes,
      expiryMinutes: options.upload?.expiryMinutes ?? 360,
      maxDurationSeconds,
      scheduledDeletionDays,
      tusChunkSize: normalizeTusChunkSize(options.upload?.tusChunkSize ?? TUS_DEFAULT_CHUNK_SIZE),
      watermarkUID: options.upload?.watermarkUID || undefined,
    },
    webhook: {
      secret: options.webhook?.secret || undefined,
      toleranceSeconds: options.webhook?.toleranceSeconds ?? 300,
    },
  }
}

export { MAX_TOKEN_TTL_SECONDS }
