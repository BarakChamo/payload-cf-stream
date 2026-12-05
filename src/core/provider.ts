/**
 * The contract between the core plugin and a video provider (Cloudflare Stream, Mux, Bunny Stream…).
 *
 * The core never imports a provider: it calls these methods and reads `capabilities` to decide which
 * admin panels and endpoints exist. Everything here is plain data, so providers can be written and
 * tested without Payload.
 */
import type { PayloadRequest } from 'payload'

import type { ProviderStats, StatsCapability } from './stats.js'

import type { VideoStatus } from './status.js'

/** Identifies a provider asset. Mux knows only the upload id until the file has arrived. */
export type ProviderRef = {
  /** The provider's asset id (Cloudflare uid, Mux asset id, Bunny guid). */
  assetId?: null | string
  /** Playback id, for providers that separate it from the asset id (Mux). */
  playbackId?: null | string
  /** Upload id, for providers where an upload becomes an asset in a second step (Mux). */
  uploadId?: null | string
}

export type DownloadType = 'audio' | 'default'

export type DownloadState = {
  /** Percentage complete while `processing`. */
  percent?: null | number
  status: 'error' | 'processing' | 'ready'
  url?: null | string
}

export type Downloads = Partial<Record<DownloadType, DownloadState>>

export type CaptionTrack = {
  generated?: boolean
  label?: null | string
  /** BCP 47 language tag. */
  language: string
  status?: 'error' | 'processing' | 'ready'
}

/** An extra audio track (a dub, another language). The video's own audio isn't listed. */
export type AudioTrack = {
  /** Plays by default instead of the video's own audio. */
  default?: boolean
  id: string
  /** The name players show in their audio menu. */
  label: string
  /** BCP 47 tag, where the provider stores one (Mux). */
  language?: null | string
  status: 'error' | 'processing' | 'ready'
}

/** A new audio track, downloaded by the provider from a public http(s) `url`. */
export type AudioTrackInput = { label: string; language?: string; url: string }

/** A provider asset in neutral form, as returned by every read. */
export type NeutralAsset = {
  allowedOrigins?: null | string[]
  assetId: string
  createdAt?: null | string
  creator?: null | string
  /** Seconds. */
  duration?: null | number
  error?: null | { code?: null | string; message?: null | string }
  height?: null | number
  playbackId?: null | string
  /** Encoding progress 0–100, when the provider reports it. */
  progress?: null | number
  /** The raw provider payload, stored (hidden) on the document for debugging. */
  providerData?: null | Record<string, unknown>
  readyAt?: null | string
  readyToStream: boolean
  /** Playback requires a signed token. */
  signedPlayback?: boolean
  /** Bytes. */
  size?: null | number
  status: VideoStatus
  /** Poster frame position in seconds. */
  thumbnailTime?: null | number
  /** The provider-side name of the asset (Cloudflare `meta.name`), used as the title when adopting. */
  title?: null | string
  uploadedAt?: null | string
  /** The upload the asset came from, for two-step providers (Mux), so documents still pending match it. */
  uploadId?: null | string
  width?: null | number
}

/** The poster an editor chose for a video. */
export type StoredPoster =
  | {
      /** A looping clip. Seconds. */
      clip: { duration: number; start: number }
      mode: 'animated'
    }
  | {
      /** An absolute URL of the editor's image. */
      imageUrl: string
      mode: 'image'
    }
  | {
      /** Providers with `posterFrame: 'choices'`: the generated thumbnail, 1-based. */
      choice?: null | number
      mode: 'frame'
      /** Providers with `posterFrame: 'time'`: the frame position in seconds. */
      time?: null | number
    }

/** What the core knows about a stored video when it asks a provider for playback URLs. */
export type StoredAsset = {
  assetId: string
  downloads?: null | { audio?: null | string; mp4?: null | string }
  duration?: null | number
  height?: null | number
  playbackId?: null | string
  /** The editor's poster. Absent: the provider's default (or `thumbnailTime`). */
  poster?: null | StoredPoster
  providerData?: null | Record<string, unknown>
  signedPlayback: boolean
  width?: null | number
}

/** Where a watermark sits on the video. */
export type WatermarkPosition = 'bottom-left' | 'bottom-right' | 'center' | 'top-left' | 'top-right'

export const WATERMARK_POSITIONS: readonly WatermarkPosition[] = ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center']

/**
 * An image burned into the video while it's encoded. `margin` and `scale` (the image's width) are
 * percentages of the video's width, `opacity` 0–100. `imageUrl` is fetched by the provider.
 */
export type WatermarkSpec = { imageUrl: string; margin: number; name: string; opacity: number; position: WatermarkPosition; scale: number }

/** A new asset's watermark, with this provider's profile id when it keeps profiles. */
export type WatermarkInput = { profileId?: string } & WatermarkSpec

/** Settings shared by every way of creating an asset. */
export type AssetSettings = {
  /** Embed allow-list. Omit to use the provider's default. */
  allowedOrigins?: string[]
  /** Stored on the asset when the provider supports it (default: the uploading user's id). */
  creator?: string
  meta?: Record<string, unknown>
  signedPlayback: boolean
  /** Poster frame position in seconds, when the provider can apply it at creation. */
  thumbnailTime?: number
  title: string
  /**
   * The watermark to burn in, for providers with `capabilities.watermarks`. `null`: none, not even a
   * watermark from the provider's own options. Undefined: the provider's own default, if any.
   */
  watermark?: null | WatermarkInput
}

export type UploadInput = {
  /** The Payload document being replaced, when known. */
  docId?: number | string
  filename?: string
  /** Lower the provider's maximum duration for this upload (Cloudflare reserves storage for it). */
  maxDurationSeconds?: number
  /** The browser's origin, for providers that restrict the upload URL to it (Mux `cors_origin`). */
  origin?: string
  /** File size in bytes. */
  size: number
} & AssetSettings

export type ImportInput = {
  /** Public http(s) URL the provider fetches the video from. */
  url: string
} & AssetSettings

export type ServerUploadInput = {
  file: Blob | Uint8Array
  filename?: string
} & AssetSettings

/**
 * How the browser sends the file. The admin uploader (and `useVideoUpload`) supports all three.
 * - `post`: one multipart POST of the file to `url` (field `fieldName`, default `file`), named
 *   `fileName` when set (default: the file's own name)
 * - `tus`: resumable tus upload, either to an upload that already exists (`uploadUrl`) or created by
 *   the client at `endpoint` with `headers` and `metadata`
 * - `put-chunked`: sequential `PUT` requests with `Content-Range` headers to `url`
 */
export type DirectUpload = (
  | {
      chunkMultiple?: number
      chunkSize: number
      headers?: Record<string, string>
      protocol: 'put-chunked'
      url: string
    }
  | {
      chunkSize?: number
      endpoint?: string
      headers?: Record<string, string>
      metadata?: Record<string, string>
      protocol: 'tus'
      uploadUrl?: string
    }
  | { fieldName?: string; fileName?: string; protocol: 'post'; url: string }
) & {
  /** The asset (or pending upload) the file belongs to. */
  ref: ProviderRef
}

export type UploadProtocol = DirectUpload['protocol']

/** Editable settings pushed to the provider when an editor saves a document. */
export type AssetPatch = {
  allowedOrigins?: string[]
  /**
   * The poster, for providers that store it: one of their generated thumbnails (`choice`, 1-based) or
   * an image the provider fetches (`imageUrl`). `null` restores the provider's default.
   */
  poster?: { choice: number } | { imageUrl: string } | null
  meta?: Record<string, unknown>
  signedPlayback?: boolean
  /**
   * The poster frame, in seconds. `null` clears it, restoring the provider's default frame (Mux: the
   * middle of the video; Cloudflare: the first frame). Providers without `thumbnailTime` never get it.
   */
  thumbnailTime?: null | number
  title?: string
}

export type PlaybackOptions = {
  /** Let the provider make network calls to sign (e.g. Cloudflare's /token API). False on reads. */
  allowNetwork: boolean
  /** Include download permission in the token. */
  downloadable?: boolean
  /** Signed token lifetime in seconds, already capped at `maxTokenTtlSeconds`. */
  expiresIn: number
  /** Provider-specific signing options, passed through from `getPlayback()` (e.g. Cloudflare `accessRules`). */
  providerOptions?: Record<string, unknown>
  /** False when the reader may not receive signed URLs: signed assets then return `urls: null`. */
  sign: boolean
}

export type PlaybackUrls = {
  /** Animated preview (GIF/WebP), when the provider has one: the editor's clip when they chose one. */
  animated?: string
  /** DASH manifest. Not every provider has one. */
  dash?: string
  /** MP4 download, when enabled for the video. */
  downloadMp4?: string
  hls: string
  /** The provider's embeddable player. */
  iframe: string
  /**
   * The poster to show before playback: a still frame, an animated clip or the editor's own image,
   * as chosen in the admin. Default: `thumbnail`.
   */
  poster?: string
  /**
   * Seek-preview thumbnails as a WebVTT thumbnails track (Vidstack, Plyr, Video.js, Media Chrome…):
   * the provider's own, or one the plugin generates from frame thumbnails.
   */
  storyboard?: string
  /** A still frame (the editor's frame, or the provider's default). Also for lists and social cards. */
  thumbnail: string
  /** The provider's hosted watch page, when it has one. */
  watch?: string
}

export type PlaybackResult = {
  /** ISO timestamp when the signed token expires. */
  expiresAt?: string
  /** Mux Data environment key (public) for players that report to Mux Data with `mux-embed`. */
  muxDataEnvKey?: string
  /** True when the URLs contain a signed token. */
  signed: boolean
  token?: string
  /** null when the asset needs a signed token that the provider couldn't (or may not) create. */
  urls: null | PlaybackUrls
}

export type WebhookEvent = {
  /** The asset's current state, when the notification carries it. Otherwise the core fetches it. */
  asset?: NeutralAsset
  /** Delivery id, used to drop duplicate deliveries. */
  eventId?: string
  ref: ProviderRef
}

export type WebhookResult =
  | { events: WebhookEvent[]; ok: true }
  | { ok: false; reason: string; status: 400 | 401 }

/**
 * How to set up a provider's webhook, for the `webhooks` CLI command, the admin's webhook status and
 * error messages. Steps may contain `{url}`, replaced with the endpoint URL to register.
 */
export type WebhookSetup = {
  /** The URL can be registered through the provider's API (`npx payload-video-streaming webhooks --register`). */
  apiRegistration?: boolean
  /** Where the secret is configured, e.g. "MUX_WEBHOOK_SECRET (`webhook.secret`)". */
  secret: string
  /** Where the correct secret value is found, e.g. "the webhook's signing secret in the Mux dashboard". */
  secretLocation: string
  /** How to register the URL, one step per entry. */
  steps: string[]
}

/** Present only when webhooks are configured (e.g. a signing secret was given). */
export type ProviderWebhook = {
  /** Verifies a notification and turns it into events. `rawBody` is the exact request body. */
  handle(input: { headers: Headers; rawBody: string }): Promise<WebhookResult>
}

/** An extra endpoint, mounted at `/api/<collection>/providers/<provider id><path>`. */
export type ProviderEndpoint = {
  /**
   * Who may call it, checked against the videos collection's access: `update` (default) for callers
   * who may update videos, `read` for callers who may read them, or `public` for anyone (e.g. a
   * callback the provider calls, which must then authenticate the request itself).
   */
  access?: 'public' | 'read' | 'update'
  handler: (req: PayloadRequest) => Promise<Response>
  method: 'delete' | 'get' | 'patch' | 'post' | 'put'
  path: string
}

export type ProviderCapabilities = {
  /** `listAssets` is implemented, so `adoptExisting()` works. */
  adoptExisting: boolean
  /** Per-video embed allow-list (`allowedOrigins`). */
  allowedOrigins: boolean
  /** Extra audio tracks from a URL (requires `audioTracks`): whether a language is required, renaming, a default track. Default: none. */
  audioTracks?: false | { language: boolean; rename: boolean; setDefault: boolean }
  /** Caption tracks: WebVTT upload and/or automatic generation. Requires `captions`. */
  captions: false | { generate: boolean; upload: boolean }
  /** Playback URLs include a DASH manifest. */
  dash: boolean
  /**
   * MP4 / audio downloads. `video`: enabled per video from the admin (requires `downloads`).
   * `library`: configured provider-wide; the admin only shows the state.
   */
  downloads: false | { managed: 'library' | 'video'; types: readonly DownloadType[] }
  /** `importFromUrl` is implemented. */
  importFromUrl: boolean
  /** The provider reports an encoding percentage while processing. */
  progress: boolean
  /** `uploadFile` is implemented. */
  serverUpload: boolean
  /**
   * `library`: one setting for every video of the provider (its configuration, `signsPlayback`);
   * read-only per video. `video`: a per-video toggle (for custom providers). false: never signed.
   */
  signedPlayback: 'library' | 'video' | false
  /** The poster frame can be chosen (`thumbnailTime`). */
  thumbnailTime: boolean
  /**
   * How editors choose a still poster. `time`: any frame (`thumbnailTime`). `choices`: one of the
   * provider's generated thumbnails (`posterChoices()`). Default: `time` when `thumbnailTime`, else none.
   */
  posterFrame?: 'choices' | 'time' | false
  /**
   * Animated posters. `clip`: any start and length. `preview`: the provider's own fixed preview.
   * Default: none.
   */
  animatedPoster?: 'clip' | 'preview' | false
  /**
   * Seek-preview thumbnails (`urls.storyboard`). `native`: the provider publishes them. `generated`:
   * the plugin serves a WebVTT track of `frameUrl()` frames, or `storyboardVtt()`'s. Default: none.
   */
  storyboard?: 'generated' | 'native' | false
  /** Viewing stats (`stats`): which metrics, how far back, and whether library totals exist. Default: none. */
  stats?: StatsCapability
  /** Protocols `createDirectUpload` may return. */
  uploadProtocols: readonly UploadProtocol[]
  /**
   * Watermarks burned in at encode time (`AssetSettings.watermark`). `profiles`: the provider keeps
   * reusable profiles (`watermarks.createProfile()`), and new assets get the profile's id. `overlay`:
   * the spec is sent with every new asset. Default: none.
   */
  watermarks?: 'overlay' | 'profiles' | false
  /** The provider can send signed webhooks (configured separately, see `webhook`). */
  webhooks: boolean
}

/** What the core offers a provider when it uploads a caption file. */
export type CaptionUploadContext = {
  /**
   * Publishes the caption file at a short-lived, signed public URL served by the plugin, for providers
   * that fetch captions from a URL instead of accepting the file (Mux). The URL works without a Payload
   * session until it expires (default one hour), so the provider must be able to reach your server.
   */
  publicUrl(): Promise<string>
}

/** The result of resolving a pending upload (see `VideoProvider.resolveUpload`). */
export type UploadResolution = {
  /** Set when the upload will never produce an asset (cancelled, expired, failed). */
  error?: { code: string; message: string }
} & ProviderRef

export interface VideoProvider {
  /** Extra audio tracks. Present exactly when `capabilities.audioTracks` is set. */
  audioTracks?: {
    add(ref: ProviderRef, input: AudioTrackInput): Promise<AudioTrack>
    list(ref: ProviderRef): Promise<AudioTrack[]>
    remove(ref: ProviderRef, id: string): Promise<void>
    /** Renames a track or makes it the default (unsetting the others; a default can't be unset). */
    update?(ref: ProviderRef, id: string, patch: { default?: true; label?: string }): Promise<AudioTrack>
  }
  /** Caption tracks. Present exactly when `capabilities.captions` is set. */
  captions?: {
    generate?(ref: ProviderRef, language: string): Promise<CaptionTrack>
    list(ref: ProviderRef): Promise<CaptionTrack[]>
    remove(ref: ProviderRef, language: string): Promise<void>
    upload?(ref: ProviderRef, language: string, vtt: Blob | string, context: CaptionUploadContext): Promise<CaptionTrack>
  }
  readonly capabilities: ProviderCapabilities
  /** Creates an upload the browser sends the file to. */
  createDirectUpload(input: UploadInput): Promise<DirectUpload>
  /**
   * Deletes an asset. Resolves when it is already gone. Called with only `uploadId` for an upload that
   * never became an asset (two-step providers cancel it; others may ignore it).
   */
  deleteAsset(ref: ProviderRef): Promise<void>
  /** Downloads. Present exactly when `capabilities.downloads.managed` is `video`. */
  downloads?: {
    create(ref: ProviderRef, type: DownloadType): Promise<Downloads>
    list(ref: ProviderRef): Promise<Downloads>
    remove(ref: ProviderRef, type: DownloadType): Promise<void>
  }
  /** Extra endpoints the provider needs (mounted under `/providers/<id>`). */
  readonly endpoints?: ProviderEndpoint[]
  /** Reads an asset. Resolves `null` when it no longer exists. */
  getAsset(ref: ProviderRef): Promise<NeutralAsset | null>
  /** Unique id stored on every document, e.g. `cloudflare`. */
  readonly id: string
  /** Creates an asset from a public URL. Present when `capabilities.importFromUrl`. */
  importFromUrl?(input: ImportInput): Promise<NeutralAsset>
  /** Human-readable name for the admin, e.g. `Cloudflare Stream`. */
  readonly label: string
  /** Lists assets page by page (newest first). Present when `capabilities.adoptExisting`. */
  listAssets?(input: { creator?: string; cursor?: string }): Promise<{ assets: NeutralAsset[]; next?: string }>
  /**
   * With `capabilities.signedPlayback: 'library'`: whether every video of this provider is signed.
   * New videos are created this way, and existing ones are brought in line when they sync.
   */
  readonly signsPlayback?: boolean
  /** Longest signed-token lifetime the provider accepts, in seconds. */
  readonly maxTokenTtlSeconds?: number
  /** Builds playback URLs, signed when the asset needs it. */
  playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult>
  /**
   * Resolves a pending upload to its asset, when the provider creates assets in a second step (Mux).
   * Resolves without `assetId` while the file hasn't arrived, with `error` when it never will, and
   * `null` when the upload no longer exists.
   */
  resolveUpload?(uploadId: string): Promise<null | UploadResolution>
  /**
   * Pushes edited settings. `context.duration` is the stored duration, for providers that need it
   * (Cloudflare stores the poster position as a fraction). Resolves `null` when nothing was sent.
   */
  updateAsset(ref: ProviderRef, patch: AssetPatch, context: { duration?: null | number }): Promise<NeutralAsset | null>
  /**
   * The URL of the frame at `seconds`, derived from a playback result's `thumbnail` URL. Used for
   * generated storyboards and the admin's timeline. Present when frames can be addressed by time.
   */
  frameUrl?(thumbnailUrl: string, seconds: number, size?: { height?: number; width?: number }): string
  /** The generated storyboard's WebVTT (e.g. over sprites), given the signed playback `thumbnail`. */
  storyboardVtt?(asset: StoredAsset, thumbnailUrl: string): null | string
  /** Viewing stats. Present exactly when `capabilities.stats` is set. */
  readonly stats?: ProviderStats
  /** Generated thumbnails editors can choose as the poster (`posterFrame: 'choices'`), in order. */
  posterChoices?(asset: StoredAsset): string[]
  /** Uploads a file from the server. Present when `capabilities.serverUpload`. */
  uploadFile?(input: ServerUploadInput): Promise<NeutralAsset>
  /** Watermark profiles. Present exactly when `capabilities.watermarks` is `profiles`. */
  readonly watermarks?: {
    /** Creates a profile from a spec and resolves its id. Profiles can't be changed, only replaced. */
    createProfile(spec: WatermarkSpec): Promise<string>
    /** Deletes a profile. Videos already encoded with it keep their watermark. Resolves when it's gone already. */
    deleteProfile(id: string): Promise<void>
  }
  /** Webhook handling. Present when webhooks are supported *and* configured. */
  readonly webhook?: ProviderWebhook
  /** How to set up this provider's webhook (shown by the CLI, the admin and error messages). */
  readonly webhookSetup?: WebhookSetup
}

/** A provider's poster and storyboard support, with the defaults applied. */
export const posterCapabilities = (caps: ProviderCapabilities) => ({
  animatedPoster: caps.animatedPoster ?? false,
  posterFrame: caps.posterFrame ?? (caps.thumbnailTime ? ('time' as const) : false),
  storyboard: caps.storyboard ?? false,
})

/** What the admin components need to know about a provider. */
export type ClientProviderInfo = {
  capabilities: ProviderCapabilities
  id: string
  label: string
}

export const clientProviderInfo = (provider: VideoProvider): ClientProviderInfo => ({
  capabilities: provider.capabilities,
  id: provider.id,
  label: provider.label,
})
