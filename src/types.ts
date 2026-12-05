import type { StatsAdminSection, StatsRangeName } from './core/stats.js'
import type { VideoBlockArgs } from './blocks.js'
import type { CollectionConfig, PayloadRequest, TaskConfig } from 'payload'

import type { DirectUpload, PlaybackUrls, VideoProvider, WatermarkPosition, WebhookSetup } from './core/provider.js'
import type { VideoStatus } from './core/status.js'

/** The shape of a video document stored by the plugin. */
export type VideoDoc = {
  allowedOrigins?: null | string[]
  /** Provider id and asset id joined (`cloudflare:abc…`); unique, maintained by the plugin. */
  assetKey?: null | string
  /** The provider's asset id (Cloudflare uid, Mux asset id, Bunny guid). */
  assetId?: null | string
  /** Extra audio tracks, mirrored from the provider (the video's own audio isn't listed). */
  audioTracks?: null | {
    id?: null | string
    isDefault?: boolean | null
    label?: null | string
    language?: null | string
    status?: null | string
    /** The provider's track id. */
    trackId: string
  }[]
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
  /** Review state, when `moderation` is on. */
  moderation?: null | VideoModerationStatus
  /** The user who uploaded the video, when `ownership` is on (an id, or the user when populated). */
  owner?: null | number | string | { id: number | string }
  /** Virtual: playback URLs, populated on read. */
  playback?: null | VideoPlayback
  /** Playback id, for providers that separate it from the asset id (Mux). */
  playbackId?: null | string
  /** The poster editors chose (see `VideoPosterMode`). The frame position is `thumbnailTime`. */
  poster?: null | {
    /** Providers with `posterFrame: 'choices'` (Bunny): which generated thumbnail, 1-based. */
    choice?: null | number
    /** Animated posters: clip length in seconds. */
    clipDuration?: null | number
    /** Animated posters: clip start in seconds. */
    clipStart?: null | number
    /** The image (an id, or the document when populated), with `poster.imageCollection`. */
    image?: null | number | string | { id: number | string; url?: null | string }
    /** The image's absolute URL, resolved when the video is saved. */
    imageUrl?: null | string
    mode?: null | VideoPosterMode
  }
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
  /** The watermark burned in when the video was encoded (an id, or the document when populated), with `watermarks`. */
  watermark?: null | number | string | { id: number | string; name?: string }
  width?: null | number
}

export const DEFAULT_WATERMARKS_SLUG = 'video-watermarks'

/** A watermark document (`watermarks` option). Margin and scale are percentages of the video's width. */
export type WatermarkDoc = {
  id: number | string
  /** An upload (with `watermarks.imageCollection`), or `url`. */
  image?: null | number | string | { id: number | string; url?: null | string }
  /** The image's absolute URL, resolved on save. */
  imageUrl?: null | string
  margin?: null | number
  name: string
  /** 0–100. */
  opacity?: null | number
  position?: null | WatermarkPosition
  /** Provider profiles made from it, by provider id (`key`: the settings they were made from). */
  profiles?: null | Record<string, { id: string; key: string }>
  scale?: null | number
  url?: null | string
}

export type VideoAccessArgs = {
  /** The video document, when the operation targets an existing video. */
  doc?: VideoDoc
  req: PayloadRequest
}

/** Extra access check layered on top of the collection's own access control. */
export type VideoAccess = (args: VideoAccessArgs) => boolean | Promise<boolean>

export type VideoModerationStatus = 'approved' | 'pending' | 'rejected'

/** `frame`: a still frame. `animated`: a looping clip. `image`: an image from `poster.imageCollection`. */
export type VideoPosterMode = 'animated' | 'frame' | 'image'

/** Arguments of the lifecycle hooks (`hooks` option). */
export type VideoStatusChangeArgs = {
  doc: VideoDoc
  /** The document before the change; undefined when it was just created. */
  previousDoc?: VideoDoc
  /** null when the document was just created. */
  previousStatus: null | VideoStatus
  req: PayloadRequest
  status: VideoStatus
}

export type VideoLifecycleHook = (args: VideoStatusChangeArgs) => Promise<void> | void

/** What `upload.validate` is asked about. Exactly one of `size` (browser upload) or `url` (import) is set. */
export type VideoUploadCheck = {
  /** The document being replaced, if any. */
  doc?: VideoDoc
  filename?: string
  provider: string
  req: PayloadRequest
  size?: number
  /** MIME type reported by the browser, when known. */
  type?: string
  url?: string
}

/** The settings of `ownership`, resolved. */
export type ResolvedOwnership = {
  /** Who may change a video's owner. Server code without a user always may. */
  canAssign: (args: { req: PayloadRequest }) => boolean | Promise<boolean>
  field: string
  /** The auth collection owners belong to. */
  relationTo: string
}

/** The settings of `moderation`, resolved. */
export type ResolvedModeration = {
  /** Who may approve or reject videos. Server code without a user always may. */
  canModerate: (args: { req: PayloadRequest }) => boolean | Promise<boolean>
  /** The status of a new video. */
  defaultStatus: (args: { canModerate: boolean; req: PayloadRequest }) => Promise<VideoModerationStatus> | VideoModerationStatus
  field: string
}

export type VideoPluginOptions = {
  /**
   * Extra access checks. Collection access (read/create/update/delete) is always enforced first;
   * these let you restrict plugin-specific actions further.
   */
  access?: {
    /** Manage captions / audio tracks / downloads / sync. Default: collection `update` access. */
    manage?: VideoAccess
    /**
     * Who may receive playback URLs (including signed tokens) via the playback endpoint.
     * Default: anyone with collection `read` access to the video.
     */
    playback?: VideoAccess
    /**
     * Who may read viewing stats. Default: collection `update` access to the video; for library-wide
     * stats, unrestricted `update` access.
     */
    stats?: VideoAccess
    /** Create uploads / imports. Default: collection `create` access (or `update` when replacing). */
    upload?: VideoAccess
  }
  /** Extra audio tracks (dubs, other languages): a panel and `/:id/audio-tracks` endpoints. On by default; `false` turns them off. */
  audioTracks?:
    | false
    | {
        /** An upload collection (e.g. `media`) for audio files. The provider downloads them from their URL, so it must reach them. */
        sourceCollection?: string
        /** The URL the provider downloads a `sourceCollection` file from, e.g. a signed URL. Default: the file's absolute `url`. */
        sourceUrl?: (args: { doc: Record<string, unknown>; req: PayloadRequest }) => Promise<string | undefined> | string | undefined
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
    /**
     * Admin sidebar group. Default: none. A string, or labels per language (`{ en: 'Media', de: 'Medien' }`),
     * as Payload's `admin.group` takes.
     */
    adminGroup?: Record<string, string> | string
    /** Last chance to modify the generated collection config. */
    override?: (collection: CollectionConfig) => CollectionConfig
    /** Default: `videos` */
    slug?: string
  }
  /** Provider for new uploads when several are configured. Default: the first one. */
  defaultProvider?: string
  /**
   * Lifecycle hooks, called after a video's `status` changes, whatever changed it (a webhook, a sync,
   * the sync-pending task or a new upload). They run after the change is saved, inside the same
   * request, so keep them quick or queue a job. Errors are logged and never undo the change.
   */
  hooks?: {
    /** Every status change, including the first status of a new video (`previousStatus: null`). */
    afterStatusChange?: VideoLifecycleHook
    /** The video failed to upload or process (`status: 'error'`, details in `doc.error`). */
    onError?: VideoLifecycleHook
    /** The video can be played (`status: 'ready'`). */
    onReady?: VideoLifecycleHook
  }
  /**
   * Review new videos before they're shown: adds a `moderation` field (`pending`, `approved`,
   * `rejected`). It only records the decision: pair it with read access such as
   * `approvedOrOwner()` to hide unapproved videos. `true` uses the defaults below.
   */
  moderation?:
    | boolean
    | {
        /** Who may approve or reject. Default: users of the admin user collection (`admin.user`). */
        canModerate?: ResolvedModeration['canModerate']
        /** Status of new videos. Default: `approved` when the uploader may moderate, otherwise `pending`. */
        defaultStatus?: ResolvedModeration['defaultStatus']
        /** Field name. Default `moderation`. */
        field?: string
      }
  /**
   * Record who uploaded each video: adds an `owner` relationship, set from the logged-in user when a
   * video is created and protected from changes by other users. It doesn't restrict anything by
   * itself: use it in access control, e.g. `ownerOr(isAdmin)` from this package. `true` uses the
   * defaults below.
   */
  ownership?:
    | boolean
    | {
        /** Who may change a video's owner. Default: nobody (server code without a user always may). */
        canAssign?: ResolvedOwnership['canAssign']
        /** Field name. Default `owner`. */
        field?: string
        /** The auth collection of the uploaders. Default: the admin user collection (`admin.user`). */
        relationTo?: string
      }
  /** Delete the provider's asset when its document is deleted. Default: true. */
  deleteFromProvider?: boolean
  /**
   * Keeps the collection (so your schema/migrations stay stable) but disables endpoints, hooks
   * and admin components. `providers` may be empty.
   */
  disabled?: boolean
  /**
   * Viewing stats (`getVideo(payload).stats()`, `GET /:id/stats`), on by default for every provider
   * that reports them. `false` turns them off (no endpoints).
   */
  stats?:
    | false
    | {
        /** How long fetched stats are reused, in seconds. Providers rate-limit analytics queries. Default 900. 0 disables caching. */
        cacheSeconds?: number
        /**
         * The "Viewing stats" panel on each video's edit view (tables; loads when opened). `false` hides
         * it; the API still works. Shown to users with `access.stats`.
         */
        admin?:
          | false
          | {
              /** Start collapsed. Default false. */
              collapsed?: boolean
              /** Tables to show, in this order. Default: all (`totals`, `daily`, `countries`, `retention`). */
              sections?: StatsAdminSection[]
            }
        /** Range used when none is given. Default `30d`. */
        defaultRange?: StatsRangeName
        /** Only these providers (ids) serve stats, e.g. when one account's token can't read analytics. Default: all. */
        providers?: string[]
      }
  /** Posters editors choose in the admin. */
  poster?: {
    /**
     * An upload collection (e.g. `media`) editors can pick poster images from. Without it, posters
     * are frames or animated clips of the video only.
     */
    imageCollection?: string
  }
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
    /**
     * Visitors can watch the videos embedded in documents they can read (`videoField()`, video blocks,
     * rich text), even when they can't read the videos collection itself. Restricted videos are
     * excluded: signed playback, unapproved ones (with `moderation`), and those `access.playback`
     * denies. Video documents still can't be listed or fetched by id without read access.
     * Default true; `false` makes playback follow the videos collection's read access only.
     *
     * Visitors who can read a video only because it's embedded get the fields a player needs
     * (`EMBEDDED_VIDEO_FIELDS`: title, status, playback, poster, captions…), not internal ones such as
     * the owner, `meta` or the provider's raw data.
     */
    embedded?: boolean
    /** More fields visitors get on embedded videos, e.g. fields you added with `collection.override`. */
    embeddedFields?: string[]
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
  /**
   * Orphan cleanup (`getVideo(payload).cleanupOrphans()`, `npx payload-video-streaming orphans`): finds
   * provider videos that no document references, and deletes them when asked. See docs/orphans.md.
   */
  orphans?: {
    /**
     * Only consider provider videos with this `creator`, so videos other apps keep in a shared account
     * are never touched. `false` considers every video. Default: the value `upload.creator` returns for
     * a request without a user, if it returns one (a constant creator for this site); otherwise every video.
     */
    creator?: false | string
    /** Videos created less than this many days ago are skipped, so uploads in progress are kept. Default 7. */
    olderThanDays?: number
    /**
     * Registers a Payload jobs task (default slug `videoCleanupOrphans`) that runs the cleanup. Like
     * `syncPendingTask`: queue it yourself, or pass `cron` (or `schedule`). It only reports (a dry
     * run, logged and stored as the job's output) unless `dryRun: false`. Default: off.
     */
    task?:
      | boolean
      | {
          /** With `cron`, also add a `jobs.autoRun` entry for `queue`. Default `true`. */
          autoRun?: boolean
          /** Cron expression, 5 fields (or 6 with seconds), e.g. `'0 3 * * 0'` (Sundays at 03:00). */
          cron?: string
          /** `false` deletes the orphans it finds. Default `true`: report only. */
          dryRun?: boolean
          /** Jobs queue the task is scheduled on. Default `videos`. */
          queue?: string
          /** Full Payload jobs schedule. Takes precedence over `cron`/`queue`. */
          schedule?: TaskConfig['schedule']
          /** Task slug. Default `videoCleanupOrphans`. */
          slug?: string
        }
  }
  /** Defaults for new videos, for every provider. */
  upload?: {
    /**
     * File types browsers may upload through `POST /upload`: MIME types (`video/mp4`), wildcards
     * (`video/*`) or extensions (`.mp4`). Checked against the file name and the type the browser
     * reports. Default: any type (the provider rejects files it can't process).
     */
    allowedTypes?: string[]
    /** `creator` value stored on the video. Default: the uploading user's id. */
    creator?: (req: PayloadRequest) => string | undefined
    /**
     * Longest video, in seconds, for providers that enforce it at upload (Cloudflare). A request can
     * lower it but not raise it.
     */
    maxDurationSeconds?: number
    /** Largest file, in bytes, that browsers may upload through `POST /upload`. Default: no limit. */
    maxFileSize?: number
    /** New videos require signed playback URLs. Default false. */
    signedPlayback?: boolean
    /** Default poster frame position, in seconds. */
    thumbnailTime?: number
    /**
     * Your own check before every `POST /upload` and `POST /import`, e.g. a per-user quota. Return
     * `true` to allow it, or a message to refuse it (sent to the browser with status 400).
     */
    validate?: (args: VideoUploadCheck) => Promise<string | true> | string | true
  }
  /**
   * Register the video block in `config.blocks`, so blocks fields and Lexical can reference it by
   * slug (`videoBlockReferences('video')`, `BlocksFeature({ blocks: ['video'] })`).
   * Not needed when you use `videoBlock()` inline. Default false.
   */
  videoBlock?: boolean | Omit<VideoBlockArgs, 'collectionSlug'>
  /**
   * Watermark profiles: adds a `video-watermarks` collection (name, image, position, margin, size,
   * opacity) and a "Watermark" choice when uploading, for providers that support watermarks (Cloudflare
   * profiles, Mux overlays). Watermarks are burned in while a video is encoded: they can't be changed
   * afterwards. `true` uses the defaults below. Default false.
   */
  watermarks?:
    | boolean
    | {
        /**
         * Access control for the watermarks collection, passed to Payload. Default: users with unrestricted
         * `update` access to videos manage watermarks; users who may create or update videos read them.
         */
        access?: CollectionConfig['access']
        /** Admin sidebar group. Default: the videos collection's `collection.adminGroup`. */
        adminGroup?: Record<string, string> | string
        /**
         * The `name` of the watermark new videos get when the upload doesn't choose one. Uploads can still
         * choose another one, or none. Default: none.
         */
        default?: string
        /** An upload collection (e.g. `media`) to pick watermark images from. Default: `poster.imageCollection`. */
        imageCollection?: string
        /** Last chance to modify the generated collection config. */
        override?: (collection: CollectionConfig) => CollectionConfig
        /** Default `video-watermarks`. */
        slug?: string
      }
}

/** The settings of `watermarks`, resolved. */
export type ResolvedWatermarks = { slug: string } & Omit<Extract<VideoPluginOptions['watermarks'], object>, 'slug'>

export type ResolvedVideoOptions = {
  access: NonNullable<VideoPluginOptions['access']>
  audioTracks: {
    enabled: boolean
    sourceCollection?: string
    sourceUrl?: Exclude<VideoPluginOptions['audioTracks'], false | undefined>['sourceUrl']
  }
  collection: VideoPluginOptions['collection']
  collectionSlug: string
  defaultProvider?: string
  deleteFromProvider: boolean
  hooks: NonNullable<VideoPluginOptions['hooks']>
  moderation?: ResolvedModeration
  ownership?: ResolvedOwnership
  poster: { imageCollection?: string }
  stats: {
    admin: false | { collapsed: boolean; sections: StatsAdminSection[] }
    cacheSeconds: number
    defaultRange: StatsRangeName
    enabled: boolean
    providers?: string[]
  }
  playback: {
    coverDuration: { factor: number; marginSeconds: number } | false
    expiresIn: number
    /** Longest token lifetime every configured provider accepts. */
    maxTokenTtlSeconds: number
    embedded: boolean
    embeddedFields: string[]
    populateOnRead: boolean
  }
  orphans: {
    creator?: false | string
    olderThanDays: number
    task?: {
      autoRun: boolean
      cron?: string
      dryRun: boolean
      queue: string
      schedule?: TaskConfig['schedule']
      slug: string
    }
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
    allowedTypes?: string[]
    creator?: (req: PayloadRequest) => string | undefined
    maxDurationSeconds?: number
    maxFileSize?: number
    signedPlayback: boolean
    thumbnailTime?: number
    validate?: NonNullable<VideoPluginOptions['upload']>['validate']
  }
  watermarks?: ResolvedWatermarks
}

/** Result of the playback endpoint / server API, and the virtual `playback` field. */
export type VideoPlayback = {
  assetId: string
  /** ISO timestamp when the signed token expires. */
  expiresAt?: string
  /** Mux Data environment key (public), when the Mux provider sets `data.envKey`. See `monitorMuxData`. */
  muxDataEnvKey?: string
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

/** A provider video found by `cleanupOrphans()`. */
export type OrphanVideo = {
  assetId: string
  /** ISO timestamp. */
  createdAt: null | string
  creator: null | string
  /** Why deleting it failed (it's tried again on the next run). */
  deleteError?: string
  /** True once deleted (only with `dryRun: false`). */
  deleted: boolean
  /** Seconds. */
  duration: null | number
  provider: string
  /**
   * `unreferenced`: no document references it. `failedDelete`: its document was deleted, but deleting
   * the video at the provider failed then. These are included whatever their age or creator.
   */
  reason: 'failedDelete' | 'unreferenced'
  /** Bytes, when the provider reports it. */
  size: null | number
  status: null | string
  title: null | string
}

/** Result of `cleanupOrphans()`. */
export type CleanupOrphansResult = {
  /** The creator filter used; null when every video was considered. */
  creator: null | string
  /** Orphans deleted (0 in a dry run). */
  deleted: number
  /** True when nothing was deleted (the default). */
  dryRun: boolean
  /** Orphans whose delete failed. */
  failed: number
  olderThanDays: number
  /** What would be deleted (dry run), or what was. */
  orphans: OrphanVideo[]
  /** Providers that were checked. */
  providers: string[]
  /** Unreferenced videos skipped because they're newer than `olderThanDays` (or have no creation date). */
  recent: number
  /** Provider videos listed (that match the creator filter). */
  scanned: number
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

/** The latest webhook delivery and rejection a server saw for a provider. */
export type WebhookHealth = {
  /** The last accepted delivery; `matched` is false when it was about a video this site doesn't track. */
  lastDelivery?: { at: string; matched: boolean }
  /** The last refused delivery (bad signature, stale or malformed). */
  lastRejection?: { at: string; reason: string; status: number }
}

/** Result of `webhookStatus()` / `GET /webhooks`, one entry per provider. */
export type WebhookStatus = {
  /** A webhook secret is set, so deliveries are verified and applied. */
  configured: boolean
  label: string
  provider: string
  /** How to register the URL and where the secret comes from. */
  setup?: WebhookSetup
  /** The provider can send webhooks. */
  supported: boolean
  /** The endpoint to register with the provider (absolute when `serverURL` is set). */
  url: string
} & WebhookHealth
