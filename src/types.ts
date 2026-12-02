import type { CFStreamVideoBlockArgs } from './blocks.js'
import type { CollectionConfig, PayloadRequest, TaskConfig } from 'payload'

import type { StreamClient } from './cloudflare/client.js'
import type { StreamAccessRule, StreamVideoState } from './cloudflare/types.js'
import type { IframeOptions, PlaybackUrls, ThumbnailOptions } from './cloudflare/urls.js'

/** The shape of a video document stored by the plugin. */
export type CFStreamVideoDoc = {
  allowedOrigins?: null | string[]
  captions?: null | {
    generated?: boolean | null
    id?: null | string
    label?: null | string
    language: string
    status?: null | string
  }[]
  cloudflare?: null | Record<string, unknown>
  createdAt?: string
  creator?: null | string
  downloads?: null | {
    audio?: null | string
    audioPercent?: null | number
    mp4?: null | string
    mp4Percent?: null | number
  }
  duration?: null | number
  encodingProgress?: null | number
  error?: null | { code?: null | string; message?: null | string }
  height?: null | number
  id: number | string
  lastSyncedAt?: null | string
  meta?: null | Record<string, unknown>
  readyAt?: null | string
  readyToStream?: boolean | null
  /** Previous video kept until a replacement upload is ready. */
  replacedStreamUID?: null | string
  requireSignedURLs?: boolean | null
  size?: null | number
  status?: null | StreamVideoState
  streamUID?: null | string
  thumbnailTimestampPct?: null | number
  title?: null | string
  updatedAt?: string
  uploadedAt?: null | string
  width?: null | number
}

export type CFStreamAccessArgs = {
  /** The video document, when the operation targets an existing video. */
  doc?: CFStreamVideoDoc
  req: PayloadRequest
}

/** Extra access check layered on top of the collection's own access control. */
export type CFStreamAccess = (args: CFStreamAccessArgs) => boolean | Promise<boolean>

export type CFStreamSigningKey = {
  /** JWK (object, JSON or base64 JSON as returned by Cloudflare). */
  jwk?: object | string
  /** Key id returned by `POST /stream/keys`. */
  keyId: string
  /** PEM (raw or base64 as returned by Cloudflare). */
  pem?: string
}

export type CFStreamPluginOptions = {
  /**
   * Extra access checks. Collection access (read/create/update/delete) is always enforced first;
   * these let you restrict plugin-specific actions further.
   */
  access?: {
    /** Manage captions / downloads / sync. Default: collection `update` access. */
    manage?: CFStreamAccess
    /**
     * Who may receive playback URLs (including signed tokens) via the playback endpoint.
     * Default: anyone with collection `read` access to the video.
     */
    playback?: CFStreamAccess
    /** Create uploads / imports. Default: collection `create` access (or `update` when replacing). */
    upload?: CFStreamAccess
  }
  /** Cloudflare account id. */
  accountId: string
  /** Defaults to https://api.cloudflare.com/client/v4 – override for tests or proxies. */
  apiBaseUrl?: string
  /** API token with Account > Stream > Edit permission. */
  apiToken: string
  /** Collection customisation. */
  collection?: {
    /**
     * Access control for the videos collection, passed straight to Payload. Unset operations use
     * Payload's defaults (logged-in users only). For example, to show videos to visitors of a public
     * site: `{ read: () => true }`. Private videos stay protected by `requireSignedURLs` and
     * `access.playback`.
     */
    access?: CollectionConfig['access']
    /** Admin group label. Default: none. */
    adminGroup?: string
    /** Last chance to modify the generated collection config. */
    override?: (collection: CollectionConfig) => CollectionConfig
    /** Default: `cf-stream-videos` */
    slug?: string
  }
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
  /** Delete the Cloudflare video when its document is deleted. Default: true. */
  deleteFromCloudflare?: boolean
  /**
   * Keeps the collection (so your schema/migrations stay stable) but disables endpoints, hooks
   * and admin components.
   */
  disabled?: boolean
  /** Custom fetch (mainly for tests). */
  fetch?: typeof fetch
  /** Playback URL generation. */
  playback?: {
    /** Default access rules embedded in signed tokens. */
    accessRules?: StreamAccessRule[]
    /** Default signed token lifetime in seconds. Default 3600 (max 86400). */
    expiresIn?: number
    /**
     * Extend signed tokens so they outlast the video: a video of `duration` seconds gets at least
     * `duration × factor + marginSeconds` (still capped at 24 hours), so a token never expires while
     * someone is watching. An explicit `expiresIn` passed to `getPlayback()` or the playback endpoint
     * takes precedence. Default `{ factor: 2, marginSeconds: 600 }`; `false` always uses `expiresIn`.
     */
    coverDuration?: { factor?: number; marginSeconds?: number } | boolean
    /** Default iframe player options. */
    iframe?: IframeOptions
    /**
     * Populate a virtual `playback` field on every read (REST, GraphQL, Local API).
     * Signed videos get a fresh token when the reader passes `access.playback`.
     * Default: true.
     */
    populateOnRead?: boolean
    /** Default thumbnail options. */
    thumbnail?: ThumbnailOptions
  }
  /**
   * Register the video block in `config.blocks`, so blocks fields and Lexical can reference it by
   * slug (`cfStreamBlockReferences('cfStreamVideo')`, `BlocksFeature({ blocks: ['cfStreamVideo'] })`).
   * Not needed when you use `cfStreamVideoBlock()` inline. Default false.
   */
  videoBlock?: boolean | Omit<CFStreamVideoBlockArgs, 'collectionSlug'>
  /** Self-signing key for signed URLs. Without it, tokens are minted via Cloudflare's /token API. */
  signingKey?: CFStreamSigningKey
  /** Upload defaults. */
  upload?: {
    /** Restrict playback to these hostnames by default. */
    allowedOrigins?: string[]
    /** `creator` value stored on the video. Default: the uploading user's id. */
    creator?: (req: PayloadRequest) => string | undefined
    /** Files above this size use tus resumable uploads. Default 200MB (Cloudflare's basic upload limit). */
    directUploadMaxBytes?: number
    /** Upload URL validity in minutes. Default 360 (6h). */
    expiryMinutes?: number
    /** Max video duration Cloudflare will accept. Default 3600 (1h). Max 36000. */
    maxDurationSeconds?: number
    /** New videos require signed URLs by default. Default false. */
    requireSignedURLs?: boolean
    /**
     * Automatically delete new videos after this many days (Cloudflare `scheduledDeletion`, min 30 days
     * per Cloudflare's limits). Default: never.
     */
    scheduledDeletionDays?: number
    /** Default poster frame position (0–1). */
    thumbnailTimestampPct?: number
    /** tus chunk size in bytes. Default 50MiB (normalised to Cloudflare's constraints). */
    tusChunkSize?: number
    /** Watermark profile uid applied to new uploads. */
    watermarkUID?: string
  }
  /**
   * Registers a Payload jobs task that refreshes videos that are still processing. Use it when webhooks
   * aren't configured (or as a safety net), so documents reach `ready`/`error` even if nobody has the
   * admin open. Queue it yourself, or pass `schedule` and enable `jobs.autoRun` in your Payload config.
   */
  syncPendingTask?:
    | boolean
    | {
        /**
         * When `cron` is set, also add a `jobs.autoRun` entry for `queue` so the task runs without any
         * other configuration. Set to `false` if you run jobs yourself (e.g. a worker or `/api/payload-jobs/run`).
         * Default `true`.
         */
        autoRun?: boolean
        /** Max documents refreshed per run. Default 50. */
        batchSize?: number
        /**
         * How often to sync, as a cron expression: 5 fields, or 6 with seconds. For example
         * `'* * * * *'` (every minute) or `'*\/5 * * * *'` (every 5 minutes). Env: `CLOUDFLARE_STREAM_SYNC_CRON`.
         */
        cron?: string
        /** Jobs queue the task is scheduled on. Default `cf-stream`. */
        queue?: string
        /** Full Payload jobs schedule. Takes precedence over `cron`/`queue`. */
        schedule?: TaskConfig['schedule']
        /** Task slug. Default `cfStreamSyncPending`. */
        slug?: string
      }
  /** Webhook verification. Without a secret the webhook endpoint is disabled. */
  webhook?: {
    secret?: string
    /** Max clock skew in seconds. Default 300. */
    toleranceSeconds?: number
  }
}

export type ResolvedCFStreamOptions = {
  access: NonNullable<CFStreamPluginOptions['access']>
  collectionSlug: string
  deleteFromCloudflare: boolean
  playback: {
    accessRules?: StreamAccessRule[]
    coverDuration: { factor: number; marginSeconds: number } | false
    expiresIn: number
    iframe?: IframeOptions
    populateOnRead: boolean
    thumbnail?: ThumbnailOptions
  }
  signingKey?: CFStreamSigningKey
  syncPendingTask?: {
    autoRun: boolean
    batchSize: number
    cron?: string
    queue: string
    schedule?: TaskConfig['schedule']
    slug: string
  }
  upload: {
    allowedOrigins: string[]
    creator?: (req: PayloadRequest) => string | undefined
    directUploadMaxBytes: number
    expiryMinutes: number
    maxDurationSeconds: number
    requireSignedURLs: boolean
    scheduledDeletionDays?: number
    thumbnailTimestampPct?: number
    tusChunkSize: number
    watermarkUID?: string
  }
  webhook: { secret?: string; toleranceSeconds: number }
} & Pick<
  CFStreamPluginOptions,
  'accountId' | 'apiBaseUrl' | 'apiToken' | 'collection' | 'customerCode' | 'deliveryBaseUrl' | 'fetch'
>

/** Result of the playback endpoint / server API. */
export type CFStreamPlayback = {
  /** ISO timestamp when the signed token expires. */
  expiresAt?: string
  readyToStream: boolean
  /** True when `requireSignedURLs` is on for the video. */
  requiresSignedURLs: boolean
  /** True when the URLs below contain a signed token. */
  signed: boolean
  status: null | StreamVideoState
  token?: string
  uid: string
  /** null when the video requires signed URLs but the reader may not receive a token. */
  urls: ({ downloadMp4?: string } & PlaybackUrls) | null
}

/** Result of `syncPending()` / `POST /sync-pending`. */
export type SyncPendingResult = {
  /** Documents that were checked against Cloudflare. */
  checked: number
  /** Documents whose refresh failed (logged; retried on the next run). */
  failed: number
  /** Documents whose video no longer exists on Cloudflare (marked as `error`). */
  missing: number
}

/** Result of `adoptExisting()`. */
export type AdoptExistingResult = {
  /** Documents created for videos that weren't tracked yet. */
  created: number
  /** Videos that already had a document. */
  skipped: number
}

export type CreateUploadResult = {
  /** Payload document id. */
  id: number | string
  /** `post` → multipart POST the file to uploadURL. `tus` → resumable upload to uploadURL. */
  method: 'post' | 'tus'
  /** Recommended tus chunk size. */
  tusChunkSize?: number
  uid: string
  uploadURL: string
}

export type { StreamClient }
