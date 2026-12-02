import type { VideoBlockArgs } from './blocks.js'
import type { CollectionConfig, PayloadRequest, TaskConfig } from 'payload'

import type { DirectUpload, PlaybackUrls, VideoProvider } from './core/provider.js'
import type { VideoStatus } from './core/status.js'

/** The shape of a video document stored by the plugin. */
export type VideoDoc = {
  allowedOrigins?: null | string[]
  /** Provider id and asset id joined (`cloudflare:abc…`); unique, maintained by the plugin. */
  assetKey?: null | string
  /** The provider's asset id (Cloudflare uid, Mux asset id, Bunny guid). */
  assetId?: null | string
  captions?: null | {
    generated?: boolean | null
    id?: null | string
    label?: null | string
    language: string
    status?: null | string
  }[]
  createdAt?: string
  creator?: null | string
  downloads?: null | {
    audio?: null | string
    audioPercent?: null | number
    mp4?: null | string
    mp4Percent?: null | number
  }
  duration?: null | number
  error?: null | { code?: null | string; message?: null | string }
  height?: null | number
  id: number | string
  lastSyncedAt?: null | string
  meta?: null | Record<string, unknown>
  /** Virtual: playback URLs, populated on read. */
  playback?: null | VideoPlayback
  /** Playback id, for providers that separate it from the asset id (Mux). */
  playbackId?: null | string
  /** Encoding progress 0–100, when the provider reports it. */
  progress?: null | number
  /** Id of the provider that stores the video, e.g. `cloudflare`. */
  provider?: null | string
  /** The provider's raw payload from the last sync (hidden). */
  providerData?: null | Record<string, unknown>
  readyAt?: null | string
  readyToStream?: boolean | null
  /** Previous asset, kept until a replacement upload is ready. */
  replacedAssetId?: null | string
  /** Playback requires a signed token. */
  signedPlayback?: boolean | null
  size?: null | number
  status?: null | VideoStatus
  /** Poster frame position in seconds. */
  thumbnailTime?: null | number
  title?: null | string
  updatedAt?: string
  uploadedAt?: null | string
  /** Pending upload id, for providers that create the asset in a second step (Mux). */
  uploadId?: null | string
  width?: null | number
}

export type VideoAccessArgs = {
  /** The video document, when the operation targets an existing video. */
  doc?: VideoDoc
  req: PayloadRequest
}

/** Extra access check layered on top of the collection's own access control. */
export type VideoAccess = (args: VideoAccessArgs) => boolean | Promise<boolean>

export type VideoPluginOptions = {
  /**
   * Extra access checks. Collection access (read/create/update/delete) is always enforced first;
   * these let you restrict plugin-specific actions further.
   */
  access?: {
    /** Manage captions / downloads / sync. Default: collection `update` access. */
    manage?: VideoAccess
    /**
     * Who may receive playback URLs (including signed tokens) via the playback endpoint.
     * Default: anyone with collection `read` access to the video.
     */
    playback?: VideoAccess
    /** Create uploads / imports. Default: collection `create` access (or `update` when replacing). */
    upload?: VideoAccess
  }
  /** Collection customisation. */
  collection?: {
    /**
     * Access control for the videos collection, passed straight to Payload. Unset operations use
     * Payload's defaults (logged-in users only). For example, to show videos to visitors of a public
     * site: `{ read: () => true }`. Private videos stay protected by `signedPlayback` and
     * `access.playback`.
     */
    access?: CollectionConfig['access']
    /** Admin group label. Default: none. */
    adminGroup?: string
    /** Last chance to modify the generated collection config. */
    override?: (collection: CollectionConfig) => CollectionConfig
    /** Default: `videos` */
    slug?: string
  }
  /** Provider for new uploads when several are configured. Default: the first one. */
  defaultProvider?: string
  /** Delete the provider's asset when its document is deleted. Default: true. */
  deleteFromProvider?: boolean
  /**
   * Keeps the collection (so your schema/migrations stay stable) but disables endpoints, hooks
   * and admin components. `providers` may be empty.
   */
  disabled?: boolean
  /** Playback URL generation. */
  playback?: {
    /**
     * Extend signed tokens so they outlast the video: a video of `duration` seconds gets at least
     * `duration × factor + marginSeconds` (still capped at the provider's maximum), so a token never
     * expires while someone is watching. An explicit `expiresIn` passed to `getPlayback()` or the
     * playback endpoint takes precedence. Default `{ factor: 2, marginSeconds: 600 }`; `false` always
     * uses `expiresIn`.
     */
    coverDuration?: { factor?: number; marginSeconds?: number } | boolean
    /** Default signed token lifetime in seconds. Default 3600 (Cloudflare's maximum is 86400). */
    expiresIn?: number
    /**
     * Populate a virtual `playback` field on every read (REST, GraphQL, Local API).
     * Signed videos get a fresh token when the reader passes `access.playback`.
     * Default: true.
     */
    populateOnRead?: boolean
  }
  /** The video providers, e.g. `[cloudflareStream({ … })]`. Required unless `disabled`. */
  providers: VideoProvider[]
  /**
   * Registers a Payload jobs task that refreshes videos that are still processing. Use it when webhooks
   * aren't configured (or as a safety net), so documents reach `ready`/`error` even if nobody has the
   * admin open. Queue it yourself, or pass `cron` (or `schedule`) to run it automatically.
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
         * `'* * * * *'` (every minute) or `'*\/5 * * * *'` (every 5 minutes). Env: `VIDEO_SYNC_CRON`.
         */
        cron?: string
        /** Jobs queue the task is scheduled on. Default `videos`. */
        queue?: string
        /** Full Payload jobs schedule. Takes precedence over `cron`/`queue`. */
        schedule?: TaskConfig['schedule']
        /** Task slug. Default `videoSyncPending`. */
        slug?: string
      }
  /** Defaults for new videos, for every provider. */
  upload?: {
    /** `creator` value stored on the video. Default: the uploading user's id. */
    creator?: (req: PayloadRequest) => string | undefined
    /** New videos require signed playback URLs. Default false. */
    signedPlayback?: boolean
    /** Default poster frame position, in seconds. */
    thumbnailTime?: number
  }
  /**
   * Register the video block in `config.blocks`, so blocks fields and Lexical can reference it by
   * slug (`videoBlockReferences('video')`, `BlocksFeature({ blocks: ['video'] })`).
   * Not needed when you use `videoBlock()` inline. Default false.
   */
  videoBlock?: boolean | Omit<VideoBlockArgs, 'collectionSlug'>
}

export type ResolvedVideoOptions = {
  access: NonNullable<VideoPluginOptions['access']>
  collection: VideoPluginOptions['collection']
  collectionSlug: string
  defaultProvider?: string
  deleteFromProvider: boolean
  playback: {
    coverDuration: { factor: number; marginSeconds: number } | false
    expiresIn: number
    /** Longest token lifetime every configured provider accepts. */
    maxTokenTtlSeconds: number
    populateOnRead: boolean
  }
  providers: VideoProvider[]
  syncPendingTask?: {
    autoRun: boolean
    batchSize: number
    cron?: string
    queue: string
    schedule?: TaskConfig['schedule']
    slug: string
  }
  upload: {
    creator?: (req: PayloadRequest) => string | undefined
    signedPlayback: boolean
    thumbnailTime?: number
  }
}

/** Result of the playback endpoint / server API, and the virtual `playback` field. */
export type VideoPlayback = {
  assetId: string
  /** ISO timestamp when the signed token expires. */
  expiresAt?: string
  playbackId?: string
  provider: string
  readyToStream: boolean
  /** True when the URLs below contain a signed token. */
  signed: boolean
  /** True when the video requires signed playback URLs. */
  signedPlayback: boolean
  status: null | VideoStatus
  token?: string
  /** null when the video requires signed URLs but the reader may not receive a token. */
  urls: null | PlaybackUrls
}

/** Result of `syncPending()` / `POST /sync-pending`. */
export type SyncPendingResult = {
  /** Documents that were checked against their provider. */
  checked: number
  /** Documents whose refresh failed (logged; retried on the next run). */
  failed: number
  /** Documents whose asset no longer exists at the provider (marked as `error`). */
  missing: number
}

/** Result of `adoptExisting()`. */
export type AdoptExistingResult = {
  /** Documents created for assets that weren't tracked yet. */
  created: number
  /** Assets that already had a document. */
  skipped: number
}

/** Result of `createUpload()` / `POST /upload`. */
export type CreateUploadResult = {
  /** The provider's asset id, when it exists already (not for Mux until the upload completes). */
  assetId?: string
  /** Payload document id. */
  id: number | string
  provider: string
  /** Where and how the browser sends the file. */
  upload: DirectUpload
}
