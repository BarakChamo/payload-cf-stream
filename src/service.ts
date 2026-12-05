import type { Payload, PayloadRequest, Where } from 'payload'

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type {
  StoredPoster,
  AssetPatch,
  AudioTrack,
  CaptionTrack,
  Downloads,
  DownloadType,
  NeutralAsset,
  ProviderRef,
  StoredAsset,
  VideoProvider,
} from './core/provider.js'
import type {
  AdoptExistingResult,
  CleanupOrphansResult,
  OrphanVideo,
  WebhookHealth,
  WebhookStatus,
  CreateUploadResult,
  ResolvedVideoOptions,
  SyncPendingResult,
  VideoAccess,
  VideoDoc,
  VideoPlayback,
} from './types.js'

import type { StatsCapability, StatsOptions, StatsQuery, VideoStats, VideoStatsResult } from './core/stats.js'

import { UnsupportedFeatureError } from './core/errors.js'
import { posterCapabilities } from './core/provider.js'
import { ProviderRegistry } from './core/registry.js'
import { buildStoryboardVtt } from './core/storyboard.js'
import { resolveStatsQuery } from './core/stats.js'
import { SETTLED_STATUSES } from './core/status.js'
import { createLocalRequest } from './utils/localReq.js'
import { absoluteUrl } from './utils/request.js'
import { findDefaultWatermark, resolveWatermark } from './watermarks.js'

const PKG = 'payload-video-streaming'

/** `req.context` flag that stops the plugin's beforeChange hook from pushing changes back to the provider. */
export const SKIP_SYNC_CONTEXT_KEY = 'videoSkipSync'
/** Key used to store the service on `config.custom`. */
export const SERVICE_KEY = 'payloadVideoStreaming'

type DocData = Partial<Omit<VideoDoc, 'id'>>

/** How many webhook delivery ids are remembered (per provider) to drop duplicate deliveries. */
const WEBHOOK_DEDUPE_SIZE = 1000

const WEBHOOK_STATUS_KV_PREFIX = 'payload-video-streaming:webhook:'
/** KV key prefix of cached viewing stats. */
const STATS_KV_PREFIX = 'payload-video-streaming:stats:'
type CachedStats = { clamped: boolean; fetchedAt: string; stats: VideoStats }
/** KV key prefix of provider videos whose delete failed, for the next `cleanupOrphans()` run. */
const FAILED_DELETE_KV_PREFIX = `${PKG}:failed-delete:`
type FailedDelete = { assetId: string; at: string; error: string; provider: string }
const DAY_MS = 24 * 60 * 60 * 1000
/** Asset ids per reference query in `cleanupOrphans()`. */
const ORPHAN_QUERY_CHUNK = 100

/** Height of generated storyboard thumbnails, in pixels. */
const STORYBOARD_HEIGHT = 90

const storyboardSignature = (secret: string, id: string, expires: number): string =>
  createHmac('sha256', secret).update(`storyboard:${id}:${expires}`).digest('base64url')

const httpError = (status: number, message: string): Error => Object.assign(new Error(message), { status })

const formatSize = (bytes: number): string => {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[unit]}`
}

const shorterOf = (a?: number, b?: number): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b)

/** Whether a file matches one of `allowedTypes` (MIME types, `type/*` wildcards or `.ext` extensions). */
export const matchesAllowedType = (allowed: string[], file: { filename?: string; type?: string }): boolean => {
  const type = file.type?.toLowerCase().split(';')[0]?.trim()
  const name = file.filename?.toLowerCase()
  return allowed.some((rule) => {
    if (rule.startsWith('.')) {
      return Boolean(name?.endsWith(rule))
    }
    if (rule.endsWith('/*')) {
      return Boolean(type?.startsWith(rule.slice(0, -1)))
    }
    return type === rule
  })
}

/** KV key prefix and lifetime of caption files published for providers that fetch them by URL. */
const CAPTION_SOURCE_KV_PREFIX = `${PKG}:caption-source:`
export const CAPTION_SOURCE_TTL_SECONDS = 3600

type CaptionSourceEntry = { expires: number; language: string; text: string }

const captionSourceSignature = (secret: string, id: string, expires: number): string =>
  createHmac('sha256', secret).update(`caption-source:${id}:${expires}`).digest('base64url')

/** Maps a neutral asset onto document fields. Fields the provider doesn't report are left untouched. */
export const assetToDocData = (providerId: string, asset: NeutralAsset): DocData => {
  const data: DocData = {
    assetId: asset.assetId,
    error: { code: asset.error?.code ?? null, message: asset.error?.message ?? null },
    lastSyncedAt: new Date().toISOString(),
    provider: providerId,
    readyToStream: Boolean(asset.readyToStream),
    status: asset.status,
  }
  const optional = [
    'allowedOrigins',
    'creator',
    'duration',
    'height',
    'playbackId',
    'progress',
    'providerData',
    'readyAt',
    'signedPlayback',
    'size',
    'thumbnailTime',
    'uploadedAt',
    'width',
  ] as const
  for (const key of optional) {
    if (asset[key] !== undefined) {
      ;(data as Record<string, unknown>)[key] = asset[key]
    }
  }
  return data
}

const refOf = (doc: Pick<VideoDoc, 'assetId' | 'playbackId' | 'uploadId'>): ProviderRef => ({
  assetId: doc.assetId ?? null,
  playbackId: doc.playbackId ?? null,
  uploadId: doc.uploadId ?? null,
})

/** Default length of an animated poster, in seconds. */
export const DEFAULT_CLIP_SECONDS = 3

/** The poster a document asks for, in the form providers take. */
export const storedPoster = (doc: Pick<VideoDoc, 'poster' | 'thumbnailTime'>): StoredPoster => {
  const poster = doc.poster
  if (poster?.mode === 'image' && poster.imageUrl) {
    return { imageUrl: poster.imageUrl, mode: 'image' }
  }
  if (poster?.mode === 'animated') {
    const start = poster.clipStart ?? doc.thumbnailTime ?? 0
    return { clip: { duration: poster.clipDuration || DEFAULT_CLIP_SECONDS, start: Math.max(0, start) }, mode: 'animated' }
  }
  return { choice: poster?.choice ?? null, mode: 'frame', time: doc.thumbnailTime ?? null }
}

const storedAsset = (doc: VideoDoc): StoredAsset => ({
  assetId: doc.assetId!,
  downloads: doc.downloads ?? null,
  duration: doc.duration ?? null,
  height: doc.height ?? null,
  playbackId: doc.playbackId ?? null,
  poster: storedPoster(doc),
  providerData: doc.providerData ?? null,
  signedPlayback: Boolean(doc.signedPlayback),
  width: doc.width ?? null,
})

const docTitle = (doc: Pick<VideoDoc, 'title'> | undefined, fallback?: string) =>
  (doc?.title && String(doc.title)) || fallback || undefined

/**
 * Server-side API for the plugin. Retrieve it with `getVideo(payload)`.
 */
export class VideoService {
  readonly options: ResolvedVideoOptions
  readonly providers: ProviderRegistry
  private payload?: Payload
  private readonly seenWebhookEvents = new Map<string, Set<string>>()

  constructor(options: ResolvedVideoOptions) {
    this.options = options
    this.providers = new ProviderRegistry(options.providers, options.defaultProvider)
  }

  get collectionSlug(): string {
    return this.options.collectionSlug
  }

  /** Called on init so server-API calls can omit `req`. */
  attach(payload: Payload): void {
    this.payload = payload
  }

  /** A configured provider by id (default: `defaultProvider`). */
  provider<T extends VideoProvider = VideoProvider>(id?: null | string): T {
    return this.providers.get(id) as T
  }

  /** The provider that stores a document's video. */
  providerFor(doc: Pick<VideoDoc, 'provider'>): VideoProvider {
    return this.providers.get(doc.provider)
  }

  private async resolveReq(req?: PayloadRequest): Promise<PayloadRequest> {
    if (req) {
      return req
    }
    if (!this.payload) {
      throw new Error(`[${PKG}] Payload is not initialised yet – pass \`req\` explicitly`)
    }
    return createLocalRequest(this.payload)
  }

  // ---------------------------------------------------------------------------
  // Documents
  // ---------------------------------------------------------------------------

  async findDoc(id: number | string, req: PayloadRequest, overrideAccess = true): Promise<VideoDoc> {
    return (await req.payload.findByID({
      id,
      collection: this.collectionSlug as never,
      depth: 0,
      overrideAccess,
      req,
    })) as unknown as VideoDoc
  }

  /** Finds the document for a provider asset, by asset id or (for pending uploads) upload id. */
  async findDocByAsset(providerId: string, ref: ProviderRef, req: PayloadRequest): Promise<null | VideoDoc> {
    const match: Where[] = []
    if (ref.assetId) {
      match.push({ assetId: { equals: ref.assetId } })
    }
    if (ref.uploadId) {
      match.push({ uploadId: { equals: ref.uploadId } })
    }
    if (!match.length) {
      return null
    }
    const { docs } = await req.payload.find({
      collection: this.collectionSlug as never,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      where: { and: [{ provider: { equals: providerId } }, { or: match }] },
    })
    return (docs[0] as unknown as undefined | VideoDoc) ?? null
  }

  /** Updates a doc without triggering a push back to the provider. */
  async updateDocSilently(id: number | string, data: DocData, req: PayloadRequest): Promise<VideoDoc> {
    const previous = req.context[SKIP_SYNC_CONTEXT_KEY]
    req.context[SKIP_SYNC_CONTEXT_KEY] = true
    try {
      return (await req.payload.update({
        id,
        collection: this.collectionSlug as never,
        context: { [SKIP_SYNC_CONTEXT_KEY]: true },
        data: data as never,
        depth: 0,
        overrideAccess: true,
        req,
      })) as unknown as VideoDoc
    } finally {
      req.context[SKIP_SYNC_CONTEXT_KEY] = previous
    }
  }

  private async createDocSilently(data: DocData, req: PayloadRequest): Promise<VideoDoc> {
    const previous = req.context[SKIP_SYNC_CONTEXT_KEY]
    req.context[SKIP_SYNC_CONTEXT_KEY] = true
    try {
      return (await req.payload.create({
        collection: this.collectionSlug as never,
        context: { [SKIP_SYNC_CONTEXT_KEY]: true },
        data: data as never,
        depth: 0,
        overrideAccess: true,
        req,
      })) as unknown as VideoDoc
    } finally {
      req.context[SKIP_SYNC_CONTEXT_KEY] = previous
    }
  }

  // ---------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------

  private creatorFor(req: PayloadRequest): string | undefined {
    const custom = this.options.upload.creator?.(req)
    const value = custom ?? (req.user ? String(req.user.id) : undefined)
    return value ? value.slice(0, 64) : undefined
  }

  /**
   * Whether a provider's videos are signed: its own setting (`signedPlayback`, the same for all of its
   * videos), else the plugin's `upload.signedPlayback`. Providers with per-video signing (custom
   * providers declaring `signedPlayback: 'video'`) take `requested` first.
   */
  signedFor(provider: VideoProvider, requested?: boolean): boolean {
    if (provider.capabilities.signedPlayback === 'video') {
      return requested ?? this.options.upload.signedPlayback
    }
    if (provider.capabilities.signedPlayback === false) {
      return false
    }
    return provider.signsPlayback ?? this.options.upload.signedPlayback
  }

  /**
   * Brings an asset's signing in line with its provider's setting (`signedFor`), for videos created
   * before the setting changed. Providers that sign per library (Bunny) already match.
   */
  private async reconcileSigning(provider: VideoProvider, asset: NeutralAsset, ref: ProviderRef, req: PayloadRequest): Promise<NeutralAsset> {
    if (provider.capabilities.signedPlayback !== 'library') {
      return asset
    }
    const wanted = this.signedFor(provider)
    if (Boolean(asset.signedPlayback) === wanted) {
      return asset
    }
    try {
      return (await provider.updateAsset({ ...ref, assetId: asset.assetId }, { signedPlayback: wanted }, { duration: asset.duration })) ?? asset
    } catch (err) {
      req.payload.logger.warn({ err, msg: `[${PKG}] could not ${wanted ? 'sign' : 'unsign'} ${provider.label} video ${asset.assetId}` })
      return asset
    }
  }

  /**
   * Updates every video whose signing differs from its provider's setting (after you change
   * `signedPlayback`), `limit` at a time. Videos also update on their own when they next sync.
   */
  async applySigning({ limit = 100, req: reqArg }: { limit?: number; req?: PayloadRequest } = {}): Promise<{ failed: number; updated: number }> {
    const req = await this.resolveReq(reqArg)
    let updated = 0
    let failed = 0
    for (const provider of this.providers.all) {
      if (provider.capabilities.signedPlayback !== 'library') {
        continue
      }
      const wanted = this.signedFor(provider)
      const { docs } = await req.payload.find({
        collection: this.collectionSlug as never,
        depth: 0,
        limit,
        overrideAccess: true,
        req,
        where: {
          and: [
            { provider: { equals: provider.id } },
            { assetId: { exists: true } },
            wanted ? { or: [{ signedPlayback: { equals: false } }, { signedPlayback: { exists: false } }] } : { signedPlayback: { equals: true } },
          ],
        },
      })
      for (const doc of docs as unknown as VideoDoc[]) {
        try {
          const asset = await provider.updateAsset(refOf(doc), { signedPlayback: wanted }, { duration: doc.duration })
          if (asset) {
            await this.applyAsset(provider, asset, req, doc)
          } else {
            await this.updateDocSilently(doc.id, { signedPlayback: wanted }, req)
          }
          updated++
        } catch (err) {
          failed++
          req.payload.logger.warn({ err, msg: `[${PKG}] could not update the signing of video ${doc.id}` })
        }
      }
    }
    return { failed, updated }
  }

  /**
   * Applies `upload.maxFileSize`, `upload.allowedTypes` and `upload.validate` to a browser upload
   * (`size`) or an import (`url`). Throws an HTTP error (413, 415 or 400) when one refuses it. The
   * endpoints call it; server code calling `createUpload()` or `importFromUrl()` directly is trusted.
   */
  async checkUploadRules(input: {
    doc?: VideoDoc
    filename?: string
    provider?: string
    req: PayloadRequest
    size?: number
    type?: string
    url?: string
  }): Promise<void> {
    const { allowedTypes, maxFileSize, validate } = this.options.upload
    if (input.size !== undefined && maxFileSize !== undefined && input.size > maxFileSize) {
      throw httpError(413, `Videos can be at most ${formatSize(maxFileSize)}`)
    }
    if (input.size !== undefined && allowedTypes?.length && !matchesAllowedType(allowedTypes, input)) {
      throw httpError(415, `This file type isn't allowed. Allowed: ${allowedTypes.join(', ')}`)
    }
    if (validate) {
      const provider = input.doc?.provider || input.provider || this.providers.defaultId || ''
      const result = await validate({ ...input, provider })
      if (result !== true) {
        throw httpError(400, typeof result === 'string' && result ? result : 'This upload was refused')
      }
    }
  }

  /**
   * Creates an upload for a browser (or any client) and a document to track it. Pass `id` to replace the
   * video of an existing document (it keeps its provider). The result says how to send the file.
   */
  async createUpload(args: {
    data?: DocData
    filename?: string
    id?: number | string
    maxDurationSeconds?: number
    /** The browser's origin, for providers that lock upload URLs to it. */
    origin?: string
    /** Provider id for new documents. Default: `defaultProvider`. */
    provider?: string
    /** The current request (pass it inside hooks/endpoints to share the transaction). */
    req?: PayloadRequest
    signedPlayback?: boolean
    size: number
    /**
     * With `watermarks`: the watermark to burn in (its id), `null` for none, or undefined for
     * `watermarks.default`. Ignored by providers without watermarks unless an id is given.
     */
    watermark?: null | number | string
  }): Promise<CreateUploadResult> {
    const { id, size } = args
    const req = await this.resolveReq(args.req)
    if (!Number.isFinite(size) || size <= 0) {
      throw httpError(400, 'size must be a positive number of bytes')
    }
    const existing = id !== undefined ? await this.findDoc(id, req) : undefined
    const existingProvider = existing && (existing.assetId || existing.uploadId) ? existing.provider : undefined
    if (existingProvider && args.provider && args.provider !== existingProvider) {
      throw httpError(400, `This video is stored on "${existingProvider}"; a replacement must use the same provider`)
    }
    const provider = this.provider(existingProvider || args.provider)
    const title = args.data?.title || docTitle(existing) || args.filename?.replace(/\.[^.]+$/, '') || 'Untitled video'
    const signedPlayback = this.signedFor(provider, args.signedPlayback ?? existing?.signedPlayback ?? undefined)
    const allowedOrigins = args.data?.allowedOrigins ?? existing?.allowedOrigins ?? undefined
    const thumbnailTime = args.data?.thumbnailTime ?? existing?.thumbnailTime ?? this.options.upload.thumbnailTime
    const creator = this.creatorFor(req)
    const watermark = await resolveWatermark(this, provider.id, args.watermark, req)

    const upload = await provider.createDirectUpload({
      allowedOrigins: allowedOrigins ?? undefined,
      creator,
      docId: existing?.id,
      filename: args.filename,
      maxDurationSeconds: shorterOf(args.maxDurationSeconds, this.options.upload.maxDurationSeconds),
      meta: args.data?.meta ?? existing?.meta ?? undefined,
      origin: args.origin,
      signedPlayback,
      size,
      thumbnailTime: thumbnailTime ?? undefined,
      title,
      ...(watermark ? { watermark: watermark.input } : {}),
    })
    const { ref } = upload

    const docData: DocData = {
      ...args.data,
      allowedOrigins: allowedOrigins ?? [],
      assetId: ref.assetId ?? null,
      creator: creator ?? null,
      duration: null,
      error: { code: null, message: null },
      height: null,
      playbackId: ref.playbackId ?? null,
      progress: null,
      provider: provider.id,
      providerData: null,
      readyAt: null,
      readyToStream: false,
      signedPlayback,
      size,
      status: 'waiting',
      thumbnailTime: thumbnailTime ?? null,
      title,
      uploadedAt: null,
      uploadId: ref.uploadId ?? null,
      ...this.watermarkData(watermark),
      width: null,
    }

    let doc: VideoDoc
    try {
      if (existing) {
        // Keep the previous asset until the replacement is ready (deleted in applyAsset), so a
        // cancelled or failed replacement upload never loses the original.
        const previousId = existing.assetId
        const changed = Boolean(previousId && previousId !== ref.assetId)
        const replacedAssetId = changed && existing.status === 'ready' ? previousId! : (existing.replacedAssetId ?? null)
        if (changed && previousId !== replacedAssetId) {
          // The previous upload never became ready – nothing worth keeping.
          await provider.deleteAsset({ assetId: previousId }).catch((err: unknown) => this.recordFailedDelete(provider, previousId!, err, req))
        } else if (!previousId && existing.uploadId && existing.uploadId !== ref.uploadId) {
          // A previous upload that never produced an asset (two-step providers): cancel it.
          await provider.deleteAsset({ uploadId: existing.uploadId }).catch(() => undefined)
        }
        doc = await this.updateDocSilently(existing.id, { ...docData, audioTracks: [], captions: [], downloads: {}, replacedAssetId }, req)
      } else {
        doc = await this.createDocSilently(docData, req)
      }
    } catch (err) {
      // Don't leave orphaned pending uploads around at the provider.
      if (ref.assetId || ref.uploadId) {
        await provider.deleteAsset(ref).catch(() => undefined)
      }
      throw err
    }

    return { ...(ref.assetId ? { assetId: ref.assetId } : {}), id: doc.id, provider: provider.id, upload }
  }

  /** Imports a video from a public URL (the provider fetches it) and creates a document for it. */
  async importFromUrl(args: {
    data?: DocData
    provider?: string
    req?: PayloadRequest
    signedPlayback?: boolean
    url: string
    /** The watermark (see `createUpload`). */
    watermark?: null | number | string
  }): Promise<VideoDoc> {
    const req = await this.resolveReq(args.req)
    let parsed: URL
    try {
      parsed = new URL(args.url)
    } catch {
      throw httpError(400, 'url must be a valid absolute URL')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw httpError(400, 'url must use http or https')
    }
    const provider = this.provider(args.provider)
    this.providers.require(provider, 'importing videos from a URL', Boolean(provider.importFromUrl))
    const title =
      args.data?.title ||
      decodeURIComponent(parsed.pathname.split('/').pop() || '').replace(/\.[^.]+$/, '') ||
      'Imported video'
    const signedPlayback = this.signedFor(provider, args.signedPlayback)
    const thumbnailTime = args.data?.thumbnailTime ?? this.options.upload.thumbnailTime
    const watermark = await resolveWatermark(this, provider.id, args.watermark, req)
    const asset = await provider.importFromUrl!({
      allowedOrigins: args.data?.allowedOrigins ?? undefined,
      creator: this.creatorFor(req),
      meta: args.data?.meta ?? undefined,
      signedPlayback,
      thumbnailTime,
      title,
      url: parsed.toString(),
      ...(watermark ? { watermark: watermark.input } : {}),
    })
    return this.createDocForAsset(provider, asset, { ...args.data, thumbnailTime: thumbnailTime ?? null, title, ...this.watermarkData(watermark) }, req)
  }

  /** Uploads a file from the server (Buffer/Uint8Array/Blob) and creates a document for it. */
  async uploadFile(args: {
    data?: DocData
    file: Blob | Uint8Array
    filename?: string
    provider?: string
    req?: PayloadRequest
    signedPlayback?: boolean
    /** The watermark (see `createUpload`). */
    watermark?: null | number | string
  }): Promise<VideoDoc> {
    const req = await this.resolveReq(args.req)
    const provider = this.provider(args.provider)
    this.providers.require(provider, 'server-side uploads', Boolean(provider.uploadFile))
    const watermark = await resolveWatermark(this, provider.id, args.watermark, req)
    const title = args.data?.title || args.filename?.replace(/\.[^.]+$/, '') || 'Untitled video'
    const thumbnailTime = args.data?.thumbnailTime ?? this.options.upload.thumbnailTime
    const asset = await provider.uploadFile!({
      allowedOrigins: args.data?.allowedOrigins ?? undefined,
      creator: this.creatorFor(req),
      file: args.file,
      filename: args.filename,
      meta: args.data?.meta ?? undefined,
      signedPlayback: this.signedFor(provider, args.signedPlayback),
      thumbnailTime,
      title,
      ...(watermark ? { watermark: watermark.input } : {}),
    })
    return this.createDocForAsset(provider, asset, { ...args.data, thumbnailTime: thumbnailTime ?? null, title, ...this.watermarkData(watermark) }, req)
  }

  /** The `watermark` field of a new video, when the collection has it (`watermarks`). */
  private watermarkData(watermark: Awaited<ReturnType<typeof resolveWatermark>>): DocData {
    return this.options.watermarks ? { watermark: watermark?.id ?? null } : {}
  }

  /**
   * The watermarks an uploader may choose (those `req` may read), and the default's id, for providers
   * with `capabilities.watermarks`. Empty when `watermarks` is off.
   */
  async listWatermarks(reqArg?: PayloadRequest): Promise<{ default: null | number | string; watermarks: { id: number | string; name: string }[] }> {
    const req = await this.resolveReq(reqArg)
    const options = this.options.watermarks
    if (!options) {
      return { default: null, watermarks: [] }
    }
    const { docs } = await req.payload.find({
      collection: options.slug as never,
      depth: 0,
      limit: 200,
      overrideAccess: !req.user,
      pagination: false,
      req,
      sort: 'name',
      ...(req.user ? { user: req.user } : {}),
    })
    const watermarks = (docs as unknown as { id: number | string; name: string }[]).map(({ id, name }) => ({ id, name }))
    const fallback = await findDefaultWatermark(this, req)
    return { default: fallback && watermarks.some((w) => w.id === fallback.id) ? fallback.id : null, watermarks }
  }

  private async createDocForAsset(
    provider: VideoProvider,
    asset: NeutralAsset,
    data: DocData,
    req: PayloadRequest,
    { deleteAssetOnFailure = true } = {},
  ): Promise<VideoDoc> {
    try {
      const fromAsset = assetToDocData(provider.id, await this.reconcileSigning(provider, asset, {}, req))
      return await this.createDocSilently(
        {
          ...data,
          ...fromAsset,
          // A requested poster position wins until it has been applied (see applyAsset).
          thumbnailTime: data.thumbnailTime ?? fromAsset.thumbnailTime ?? null,
          title: data.title,
        },
        req,
      )
    } catch (err) {
      if (deleteAssetOnFailure) {
        await provider.deleteAsset({ assetId: asset.assetId }).catch(() => undefined)
      }
      throw err
    }
  }

  // ---------------------------------------------------------------------------
  // Sync
  // ---------------------------------------------------------------------------

  /** Applies a provider asset (from the API or a webhook) to its document. */
  async applyAsset(
    providerOrId: string | VideoProvider,
    assetArg: NeutralAsset,
    req: PayloadRequest,
    doc?: null | VideoDoc,
    ref: ProviderRef = {},
  ): Promise<null | VideoDoc> {
    const provider = typeof providerOrId === 'string' ? this.provider(providerOrId) : providerOrId
    let asset = assetArg
    const target = doc ?? (await this.findDocByAsset(provider.id, { ...ref, assetId: asset.assetId }, req))
    if (!target) {
      return null
    }

    // Providers that need the duration to place the poster (Cloudflare) get it once the video is ready.
    const wanted = target.thumbnailTime
    if (
      asset.status === 'ready' &&
      target.status !== 'ready' &&
      provider.capabilities.thumbnailTime &&
      typeof wanted === 'number' &&
      (typeof asset.thumbnailTime !== 'number' || Math.abs(asset.thumbnailTime - wanted) > 0.05)
    ) {
      try {
        asset = (await provider.updateAsset({ ...refOf(target), assetId: asset.assetId }, { thumbnailTime: wanted }, { duration: asset.duration })) ?? asset
      } catch (err) {
        req.payload.logger.warn({ err, msg: `[${PKG}] could not set the poster frame of ${asset.assetId}` })
      }
    }

    asset = await this.reconcileSigning(provider, asset, refOf(target), req)

    const data = assetToDocData(provider.id, asset)
    if (data.thumbnailTime === null && typeof wanted === 'number' && asset.status !== 'ready') {
      // Not known until the video is ready: keep the requested position so it can be applied then.
      delete data.thumbnailTime
    }
    if (target.uploadId && !target.assetId) {
      data.uploadId = target.uploadId
    }
    if (asset.readyToStream && target.replacedAssetId && target.replacedAssetId !== asset.assetId) {
      if (this.options.deleteFromProvider) {
        await provider.deleteAsset({ assetId: target.replacedAssetId }).catch((err: unknown) => {
          req.payload.logger.warn({ err, msg: `[${PKG}] failed to delete replaced video ${target.replacedAssetId}` })
          return this.recordFailedDelete(provider, target.replacedAssetId!, err, req)
        })
      }
      data.replacedAssetId = null
    }
    return this.updateDocSilently(target.id, data, req)
  }

  /**
   * Fetches a document's asset, resolving a pending upload first (Mux). Resolves `undefined` while
   * the upload has no asset yet and `null` when the asset (or upload) no longer exists.
   */
  private async fetchAsset(provider: VideoProvider, doc: VideoDoc, req: PayloadRequest): Promise<NeutralAsset | null | undefined> {
    let ref = refOf(doc)
    if (!ref.assetId && ref.uploadId && provider.resolveUpload) {
      const resolved = await provider.resolveUpload(ref.uploadId)
      if (!resolved) {
        return null
      }
      const { error, ...resolvedRef } = resolved
      ref = { ...ref, ...resolvedRef }
      if (!ref.assetId) {
        await this.updateDocSilently(
          doc.id,
          {
            lastSyncedAt: new Date().toISOString(),
            // The upload will never become a video (cancelled, expired, failed).
            ...(error ? { error: { code: error.code, message: error.message }, readyToStream: false, status: 'error' as const } : {}),
          },
          req,
        )
        return undefined
      }
    }
    if (!ref.assetId) {
      return undefined
    }
    return provider.getAsset(ref)
  }

  /** Re-fetches a video from its provider and updates its document. */
  async sync(id: number | string, reqArg?: PayloadRequest): Promise<VideoDoc> {
    const req = await this.resolveReq(reqArg)
    const doc = await this.findDoc(id, req)
    if (!doc.assetId && !doc.uploadId) {
      return doc
    }
    const provider = this.providerFor(doc)
    const asset = await this.fetchAsset(provider, doc, req)
    if (asset === null) {
      throw httpError(404, `The video no longer exists on ${provider.label}`)
    }
    if (!asset) {
      return this.findDoc(id, req)
    }
    return (await this.applyAsset(provider, asset, req, doc)) ?? doc
  }

  /**
   * Refreshes documents whose video is still processing (not `ready`/`error`), oldest update first.
   * Lets documents settle without webhooks. Videos that no longer exist at their provider (e.g. an
   * upload URL that expired unused) are marked as `error` with code `notFound`.
   */
  async syncPending({
    limit = 50,
    req: reqArg,
    where,
  }: {
    limit?: number
    req?: PayloadRequest
    /** Extra constraint, e.g. to limit the run to documents a user may update. */
    where?: Where
  } = {}): Promise<SyncPendingResult> {
    const req = await this.resolveReq(reqArg)
    const { docs } = await req.payload.find({
      collection: this.collectionSlug as never,
      depth: 0,
      limit,
      overrideAccess: true,
      pagination: false,
      req,
      sort: 'updatedAt',
      where: {
        and: [
          { or: [{ assetId: { exists: true } }, { uploadId: { exists: true } }] },
          { or: [{ status: { not_in: [...SETTLED_STATUSES] } }, { status: { exists: false } }] },
          ...(where ? [where] : []),
        ],
      },
    })
    const result: SyncPendingResult = { checked: 0, failed: 0, missing: 0 }
    for (const doc of docs as unknown as VideoDoc[]) {
      if (!doc.assetId && !doc.uploadId) {
        continue
      }
      result.checked++
      try {
        const provider = this.providerFor(doc)
        const asset = await this.fetchAsset(provider, doc, req)
        if (asset === null) {
          result.missing++
          await this.markMissing(provider, doc, req)
        } else if (asset) {
          await this.applyAsset(provider, asset, req, doc)
        }
      } catch (err) {
        result.failed++
        req.payload.logger.warn({ err, msg: `[${PKG}] failed to sync video ${doc.assetId ?? doc.uploadId}` })
      }
    }
    return result
  }

  /** Marks a document whose asset no longer exists at its provider (e.g. deleted in the provider's dashboard). */
  private async markMissing(provider: VideoProvider, doc: VideoDoc, req: PayloadRequest): Promise<void> {
    await this.updateDocSilently(
      doc.id,
      {
        error: { code: 'notFound', message: `The video no longer exists on ${provider.label}` },
        lastSyncedAt: new Date().toISOString(),
        readyToStream: false,
        status: 'error',
      },
      req,
    )
  }

  /**
   * Creates documents for assets that already exist at a provider but aren't tracked yet (e.g. when
   * adopting an existing account). Existing documents are left untouched.
   */
  async adoptExisting({
    creator,
    provider: providerId,
    req: reqArg,
  }: { creator?: string; provider?: string; req?: PayloadRequest } = {}): Promise<AdoptExistingResult> {
    const req = await this.resolveReq(reqArg)
    const provider = this.provider(providerId)
    this.providers.require(provider, 'listing existing videos', Boolean(provider.listAssets))
    const result: AdoptExistingResult = { created: 0, skipped: 0 }
    let cursor: string | undefined
    for (;;) {
      const page = await provider.listAssets!({ creator, cursor })
      for (const asset of page.assets) {
        if (await this.findDocByAsset(provider.id, { assetId: asset.assetId }, req)) {
          result.skipped++
          continue
        }
        await this.createDocForAsset(provider, asset, { title: asset.title || asset.assetId }, req, { deleteAssetOnFailure: false })
        result.created++
      }
      if (!page.next || page.next === cursor) {
        return result
      }
      cursor = page.next
    }
  }

  // ---------------------------------------------------------------------------
  // Orphan cleanup
  // ---------------------------------------------------------------------------

  /**
   * Remembers a provider video whose delete failed (Payload's KV store), so the next `cleanupOrphans()`
   * run deletes it, instead of retrying inside the request that deleted its document.
   */
  async recordFailedDelete(provider: VideoProvider, assetId: string, err: unknown, req: PayloadRequest): Promise<void> {
    try {
      const entry: FailedDelete = { assetId, at: new Date().toISOString(), error: String((err as Error)?.message ?? err), provider: provider.id }
      await req.payload.kv.set(`${FAILED_DELETE_KV_PREFIX}${provider.id}:${assetId}`, entry)
    } catch (kvErr) {
      req.payload.logger.warn({ err: kvErr, msg: `[${PKG}] could not record the failed delete of ${provider.label} video ${assetId}` })
    }
  }

  /**
   * The default creator filter of `cleanupOrphans()`: `orphans.creator`, else what `upload.creator`
   * returns for a request without a user (a constant creator for this site), else none.
   */
  async orphanCreator(reqArg?: PayloadRequest): Promise<string | undefined> {
    const configured = this.options.orphans.creator
    if (configured !== undefined) {
      return configured || undefined
    }
    if (!this.options.upload.creator) {
      return undefined
    }
    try {
      const req = await this.resolveReq(reqArg)
      const value = this.options.upload.creator(await createLocalRequest(req.payload))
      return typeof value === 'string' && value ? value.slice(0, 64) : undefined
    } catch {
      return undefined
    }
  }

  /** Asset ids among `ids` (or upload ids among `uploadIds`) that a document references. */
  private async referencedIds(ids: string[], uploadIds: string[], req: PayloadRequest): Promise<Set<string>> {
    const referenced = new Set<string>()
    for (let i = 0; i < Math.max(ids.length, uploadIds.length); i += ORPHAN_QUERY_CHUNK) {
      const assetChunk = ids.slice(i, i + ORPHAN_QUERY_CHUNK)
      const uploadChunk = uploadIds.slice(i, i + ORPHAN_QUERY_CHUNK)
      const or: Where[] = [
        ...(assetChunk.length ? [{ assetId: { in: assetChunk } }, { replacedAssetId: { in: assetChunk } }] : []),
        ...(uploadChunk.length ? [{ uploadId: { in: uploadChunk } }] : []),
      ]
      // Any provider: an id another provider's document holds is never deleted.
      const { docs } = await req.payload.find({
        collection: this.collectionSlug as never,
        depth: 0,
        overrideAccess: true,
        pagination: false,
        req,
        select: { assetId: true, replacedAssetId: true, uploadId: true } as never,
        where: { or },
      })
      for (const doc of docs as unknown as VideoDoc[]) {
        for (const id of [doc.assetId, doc.replacedAssetId, doc.uploadId]) {
          if (id) {
            referenced.add(id)
          }
        }
      }
    }
    return referenced
  }

  /**
   * Finds provider videos no document references (by asset id, `replacedAssetId` or, for Mux, upload
   * id), and deletes them with `dryRun: false`. By default it only reports.
   *
   * - `creator`: only videos with this creator (default: `orphans.creator`, see `orphanCreator()`);
   *   `null` considers every video.
   * - `olderThanDays`: skip videos newer than this (default `orphans.olderThanDays`, 7), so uploads in
   *   progress are kept.
   * - `provider`: one provider (default: every provider that can list its videos).
   *
   * Videos whose delete failed when their document was deleted are included whatever their age or
   * creator, and forgotten once deleted (or gone).
   */
  async cleanupOrphans({
    creator: creatorArg,
    dryRun = true,
    olderThanDays = this.options.orphans.olderThanDays,
    provider: providerId,
    req: reqArg,
  }: {
    creator?: null | string
    dryRun?: boolean
    olderThanDays?: number
    provider?: string
    req?: PayloadRequest
  } = {}): Promise<CleanupOrphansResult> {
    if (!(Number.isFinite(olderThanDays) && olderThanDays >= 0)) {
      throw httpError(400, 'olderThanDays must be a number of days (0 or more)')
    }
    const req = await this.resolveReq(reqArg)
    const creator = creatorArg === null ? undefined : (creatorArg ?? (await this.orphanCreator(req)))
    let providers = this.providers.all
    if (providerId) {
      const one = this.provider(providerId)
      this.providers.require(one, 'listing videos', Boolean(one.listAssets))
      providers = [one]
    }
    const cutoff = Date.now() - olderThanDays * DAY_MS
    const kv = req.payload.kv
    const failedKeys = (await kv.keys().catch(() => [] as string[])).filter((k) => k.startsWith(FAILED_DELETE_KV_PREFIX))
    const result: CleanupOrphansResult = {
      creator: creator ?? null,
      deleted: 0,
      dryRun,
      failed: 0,
      olderThanDays,
      orphans: [],
      providers: providers.map((p) => p.id),
      recent: 0,
      scanned: 0,
    }

    for (const provider of providers) {
      const found = new Map<string, { asset: NeutralAsset; reason: OrphanVideo['reason'] }>()
      if (provider.listAssets) {
        // List everything before deleting anything: deleting while paging would shift page-numbered lists (Bunny).
        let cursor: string | undefined
        for (;;) {
          const page = await provider.listAssets({ creator, cursor })
          result.scanned += page.assets.length
          const referenced = await this.referencedIds(
            page.assets.map((a) => a.assetId),
            page.assets.flatMap((a) => (a.uploadId ? [a.uploadId] : [])),
            req,
          )
          for (const asset of page.assets) {
            if (referenced.has(asset.assetId) || (asset.uploadId && referenced.has(asset.uploadId))) {
              continue
            }
            const created = asset.createdAt ? Date.parse(asset.createdAt) : Number.NaN
            if (!(created <= cutoff)) {
              result.recent++
              continue
            }
            found.set(asset.assetId, { asset, reason: 'unreferenced' })
          }
          if (!page.next || page.next === cursor) {
            break
          }
          cursor = page.next
        }
      }

      // Failed deletes: the plugin's own videos, so whatever their age or creator.
      const recorded = new Map<string, string>()
      for (const key of failedKeys) {
        const entry = await kv.get<FailedDelete>(key).catch(() => null)
        if (entry?.provider === provider.id && entry.assetId) {
          recorded.set(entry.assetId, key)
        }
      }
      const forget = async (key: string | undefined) => {
        if (key && !dryRun) {
          await kv.delete(key).catch(() => undefined)
        }
      }
      const pending = [...recorded.keys()].filter((id) => !found.has(id))
      const stillReferenced = await this.referencedIds(pending, [], req)
      for (const assetId of recorded.keys()) {
        const listed = found.get(assetId)
        if (listed) {
          listed.reason = 'failedDelete'
          continue
        }
        if (stillReferenced.has(assetId)) {
          await forget(recorded.get(assetId))
          continue
        }
        let asset: NeutralAsset | null
        try {
          asset = await provider.getAsset({ assetId })
        } catch {
          asset = { assetId, readyToStream: false, status: 'error' }
        }
        if (!asset) {
          await forget(recorded.get(assetId))
          continue
        }
        found.set(assetId, { asset, reason: 'failedDelete' })
      }

      for (const { asset, reason } of found.values()) {
        const orphan: OrphanVideo = {
          assetId: asset.assetId,
          createdAt: asset.createdAt ?? null,
          creator: asset.creator ?? null,
          deleted: false,
          duration: asset.duration ?? null,
          provider: provider.id,
          reason,
          size: asset.size ?? null,
          status: asset.status ?? null,
          title: asset.title ?? null,
        }
        result.orphans.push(orphan)
        if (dryRun) {
          continue
        }
        // A document may have been created for it meanwhile (e.g. `adoptExisting()`).
        if ((await this.referencedIds([asset.assetId], asset.uploadId ? [asset.uploadId] : [], req)).size) {
          result.orphans.pop()
          continue
        }
        try {
          await provider.deleteAsset({ assetId: asset.assetId })
          orphan.deleted = true
          result.deleted++
          await forget(recorded.get(asset.assetId))
        } catch (err) {
          orphan.deleteError = String((err as Error)?.message ?? err)
          result.failed++
          req.payload.logger.warn({ err, msg: `[${PKG}] could not delete orphaned ${provider.label} video ${asset.assetId}` })
        }
      }
    }
    return result
  }

  /** Pushes editable settings from a document to its provider. */
  async pushSettings(doc: VideoDoc, previousDoc?: VideoDoc, req?: PayloadRequest): Promise<NeutralAsset | null> {
    if (!doc.assetId) {
      return null
    }
    const provider = this.providerFor(doc)
    const caps = provider.capabilities
    const changed = <K extends keyof VideoDoc>(key: K) =>
      JSON.stringify(doc[key] ?? null) !== JSON.stringify(previousDoc?.[key] ?? null)
    const patch: Parameters<VideoProvider['updateAsset']>[1] = {}
    if (caps.signedPlayback === 'video' && changed('signedPlayback')) {
      patch.signedPlayback = Boolean(doc.signedPlayback)
    }
    if (caps.allowedOrigins && changed('allowedOrigins')) {
      patch.allowedOrigins = doc.allowedOrigins ?? []
    }
    if (caps.thumbnailTime && changed('thumbnailTime')) {
      // Cleared in the admin: clear it at the provider too, or the next sync would bring the old time back.
      patch.thumbnailTime = typeof doc.thumbnailTime === 'number' ? doc.thumbnailTime : null
    }
    if (changed('title') || changed('meta')) {
      patch.meta = doc.meta ?? {}
      patch.title = doc.title ?? undefined
    }
    // Providers that store the poster themselves (Bunny): the chosen thumbnail, or the editor's image.
    let posterPatch: AssetPatch['poster'] | undefined
    if (posterCapabilities(caps).posterFrame === 'choices' && changed('poster')) {
      const poster = doc.poster
      if (poster?.mode === 'image' && poster.imageUrl) {
        posterPatch = { imageUrl: poster.imageUrl }
      } else if (poster?.mode !== 'image' && poster?.choice) {
        posterPatch = { choice: poster.choice }
      }
    }
    let asset: NeutralAsset | null = null
    if (Object.keys(patch).length) {
      asset = await provider.updateAsset(refOf(doc), patch, { duration: doc.duration })
    }
    if (posterPatch) {
      try {
        asset = (await provider.updateAsset(refOf(doc), { poster: posterPatch }, { duration: doc.duration })) ?? asset
      } catch (err) {
        if (!('imageUrl' in posterPatch)) {
          throw err
        }
        // The provider fetches the image itself, which fails for private or local URLs. The plugin's own
        // URLs still use the image, so don't block the save.
        req?.payload.logger.warn({
          err,
          msg: `[${PKG}] ${provider.label} could not fetch the poster image ${posterPatch.imageUrl}; its own player keeps the previous thumbnail`,
        })
      }
    }
    return asset
  }

  /** Handles a provider webhook: verifies it and applies its events. */
  async handleWebhook(
    providerId: string,
    input: { headers: Headers; rawBody: string },
    req: PayloadRequest,
  ): Promise<{ matched: boolean }> {
    if (!this.providers.has(providerId)) {
      throw httpError(404, `Unknown video provider "${providerId}". Configured: ${this.providers.all.map((p) => p.id).join(', ')}`)
    }
    const provider = this.provider(providerId)
    this.providers.require(provider, 'webhooks', provider.capabilities.webhooks)
    if (!provider.webhook) {
      const how = provider.webhookSetup ? ` Set ${provider.webhookSetup.secret} to turn it on.` : ''
      req.payload.logger.warn(`[${PKG}] received a ${provider.label} webhook, but no webhook secret is configured.${how}`)
      throw httpError(404, `Webhooks are not configured for ${provider.label}.${how}`)
    }
    const result = await provider.webhook.handle(input)
    if (!result.ok) {
      const hint =
        result.status === 401 && provider.webhookSetup
          ? ` Check that ${provider.webhookSetup.secret} is ${provider.webhookSetup.secretLocation}.`
          : ''
      req.payload.logger.warn(`[${PKG}] rejected ${provider.id} webhook: ${result.reason}.${hint}`)
      await this.recordWebhook(provider.id, { lastRejection: { at: new Date().toISOString(), reason: result.reason, status: result.status } }, req)
      throw httpError(result.status, result.status === 401 ? 'Invalid webhook signature' : result.reason)
    }
    let matched = false
    const seen = this.seenWebhookEvents.get(provider.id) ?? new Set<string>()
    this.seenWebhookEvents.set(provider.id, seen)
    for (const event of result.events) {
      if (event.eventId && seen.has(event.eventId)) {
        continue
      }
      const doc = await this.findDocByAsset(provider.id, event.ref, req)
      if (doc) {
        matched = true
        const asset = event.asset ?? (await this.fetchAsset(provider, { ...doc, ...refOf({ ...doc, ...event.ref }) }, req))
        if (asset) {
          await this.applyAsset(provider, asset, req, doc, event.ref)
        } else if (asset === null && doc.status !== 'error') {
          // Deleted at the provider (e.g. in its dashboard): settled videos aren't re-checked otherwise.
          await this.markMissing(provider, doc, req)
        }
      }
      // Only once applied: if applying throws, the provider's retry of this event must not be skipped.
      if (event.eventId) {
        seen.add(event.eventId)
        if (seen.size > WEBHOOK_DEDUPE_SIZE) {
          seen.delete(seen.values().next().value!)
        }
      }
    }
    await this.recordWebhook(provider.id, { lastDelivery: { at: new Date().toISOString(), matched } }, req)
    return { matched }
  }

  /** Remembers the latest delivery and rejection per provider (Payload's KV store), for `webhookStatus()`. */
  private async recordWebhook(providerId: string, change: Partial<WebhookHealth>, req: PayloadRequest): Promise<void> {
    try {
      const key = WEBHOOK_STATUS_KV_PREFIX + providerId
      const previous = (await req.payload.kv.get<WebhookHealth>(key)) ?? {}
      await req.payload.kv.set(key, { ...previous, ...change })
    } catch (err) {
      req.payload.logger.debug({ err, msg: `[${PKG}] could not record webhook status` })
    }
  }

  /**
   * For each provider: whether it supports and has configured webhooks, the URL to register, how to set
   * it up, and the latest delivery and rejection this server saw.
   * @param baseUrl the site's public origin, e.g. `https://example.com`. Default: `serverURL` from the config.
   */
  async webhookStatus(reqArg?: PayloadRequest, baseUrl?: string): Promise<WebhookStatus[]> {
    const req = await this.resolveReq(reqArg)
    const origin = (baseUrl ?? req.payload.config.serverURL ?? '').replace(/\/+$/, '')
    const apiRoute = req.payload.config.routes?.api ?? '/api'
    return Promise.all(
      this.providers.all.map(async (provider): Promise<WebhookStatus> => {
        const url = `${origin}${apiRoute}/${this.collectionSlug}/webhook/${provider.id}`
        const health = await req.payload.kv.get<WebhookHealth>(WEBHOOK_STATUS_KV_PREFIX + provider.id).catch(() => null)
        return {
          configured: Boolean(provider.webhook),
          label: provider.label,
          provider: provider.id,
          setup: provider.webhookSetup
            ? { ...provider.webhookSetup, steps: provider.webhookSetup.steps.map((step) => step.replaceAll('{url}', url)) }
            : undefined,
          supported: provider.capabilities.webhooks,
          url,
          ...(health ?? {}),
        }
      }),
    )
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /**
   * Default lifetime of a playback token for a video, in seconds: `playback.expiresIn`, extended to
   * outlast the video when `playback.coverDuration` is on (capped at the providers' maximum).
   */
  tokenLifetime(doc: Pick<VideoDoc, 'duration'>): number {
    const { coverDuration, expiresIn, maxTokenTtlSeconds } = this.options.playback
    const duration = typeof doc.duration === 'number' && doc.duration > 0 ? doc.duration : 0
    const covering = coverDuration && duration ? Math.ceil(duration * coverDuration.factor + coverDuration.marginSeconds) : 0
    return Math.min(Math.max(expiresIn, covering), maxTokenTtlSeconds)
  }

  /**
   * Builds playback URLs for a video document. Signed videos get a token when `sign` is true
   * (the default), otherwise `urls` is null.
   */
  async getPlayback(
    doc: VideoDoc,
    opts: {
      downloadable?: boolean
      expiresIn?: number
      /** Only sign locally (never call a provider's signing API, e.g. Cloudflare's rate-limited /token). */
      localSigningOnly?: boolean
      /** Provider-specific signing options, e.g. Cloudflare `accessRules`. */
      providerOptions?: Record<string, unknown>
      /** The current request: needed for URLs the plugin serves itself (generated storyboards). */
      req?: PayloadRequest
      sign?: boolean
    } = {},
  ): Promise<VideoPlayback> {
    if (!doc.assetId) {
      throw httpError(409, 'This video has not been uploaded yet')
    }
    const provider = this.providerFor(doc)
    const maxTtl = provider.maxTokenTtlSeconds ?? this.options.playback.maxTokenTtlSeconds
    const result = await provider.playback(storedAsset(doc), {
      allowNetwork: !opts.localSigningOnly,
      downloadable: opts.downloadable,
      expiresIn: Math.min(opts.expiresIn ?? this.tokenLifetime(doc), maxTtl),
      providerOptions: opts.providerOptions,
      sign: opts.sign !== false,
    })
    // Storyboards the plugin generates (from the provider's frame thumbnails) are served at a signed URL.
    const payload = opts.req?.payload ?? this.payload
    if (result.urls && payload && posterCapabilities(provider.capabilities).storyboard === 'generated' && doc.duration && doc.readyToStream) {
      result.urls = { ...result.urls, storyboard: this.storyboardUrl(doc, payload, Math.min(opts.expiresIn ?? this.tokenLifetime(doc), maxTtl)) }
    }
    return {
      assetId: doc.assetId,
      ...(doc.playbackId ? { playbackId: doc.playbackId } : {}),
      provider: provider.id,
      readyToStream: Boolean(doc.readyToStream),
      signedPlayback: Boolean(doc.signedPlayback),
      status: doc.status ?? null,
      ...result,
    }
  }

  /** A signed, expiring URL of the storyboard the plugin generates for a video. */
  private storyboardUrl(doc: VideoDoc, payload: Payload, expiresIn: number): string {
    const expires = Math.floor(Date.now() / 1000) + Math.max(expiresIn, 3600)
    const id = String(doc.id)
    const sig = storyboardSignature(payload.secret, id, expires)
    const base = (payload.config.serverURL ?? '').replace(/\/+$/, '')
    const api = payload.config.routes?.api ?? '/api'
    return `${base}${api}/${this.collectionSlug}/storyboard/${encodeURIComponent(id)}.vtt?expires=${expires}&sig=${sig}`
  }

  /**
   * The generated storyboard behind a signed URL, as WebVTT: one cue per interval pointing at the
   * provider's frame at that time. Null when the signature or expiry is wrong, or there's no video.
   */
  async readStoryboard(args: { expires: string | undefined; id: string; sig: string | undefined }, req: PayloadRequest): Promise<null | string> {
    const expires = Number(args.expires)
    if (!args.id || !Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || !args.sig) {
      return null
    }
    const expected = Buffer.from(storyboardSignature(req.payload.secret, args.id, expires))
    const given = Buffer.from(args.sig)
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return null
    }
    const doc = await this.findDoc(args.id, req).catch(() => null)
    if (!doc?.assetId || !doc.duration || !doc.provider || !this.providers.has(doc.provider)) {
      return null
    }
    const provider = this.providerFor(doc)
    if (posterCapabilities(provider.capabilities).storyboard !== 'generated') {
      return null
    }
    const playback = await this.getPlayback(doc, { expiresIn: Math.max(0, expires - Math.floor(Date.now() / 1000)) || undefined })
    if (!playback.urls) {
      return null
    }
    const thumbnail = playback.urls.thumbnail
    return provider.storyboardVtt
      ? provider.storyboardVtt(storedAsset(doc), thumbnail)
      : buildStoryboardVtt(doc.duration, (seconds) => provider.frameUrl!(thumbnail, seconds, { height: STORYBOARD_HEIGHT }))
  }

  /** The thumbnails editors can choose as the poster, for providers that offer a choice (Bunny). */
  posterChoices(doc: VideoDoc): string[] {
    const provider = this.providerFor(doc)
    this.providers.require(provider, 'choosing a generated poster', posterCapabilities(provider.capabilities).posterFrame === 'choices')
    if (!doc.assetId) {
      throw httpError(409, 'This video has not been uploaded yet')
    }
    return provider.posterChoices!(storedAsset(doc))
  }

  // ---------------------------------------------------------------------------
  // Captions & downloads
  // ---------------------------------------------------------------------------

  private captionsOf(doc: VideoDoc): NonNullable<VideoProvider['captions']> {
    const provider = this.providerFor(doc)
    this.providers.require(provider, 'captions', Boolean(provider.captions))
    return provider.captions!
  }

  /** Writes a provider-mirrored field, only on changes: a write makes documents open in the admin look stale. */
  private async mirror(doc: VideoDoc, data: DocData, current: unknown, req: PayloadRequest): Promise<void> {
    if (JSON.stringify(Object.values(data)[0]) !== JSON.stringify(current)) {
      await this.updateDocSilently(doc.id, data, req)
    }
  }

  private async storeCaptions(doc: VideoDoc, captions: CaptionTrack[], req: PayloadRequest): Promise<CaptionTrack[]> {
    const row = (c: CaptionTrack | NonNullable<VideoDoc['captions']>[number]) => ({
      generated: Boolean(c.generated),
      label: c.label ?? null,
      language: c.language,
      status: (c.status ?? 'ready') as string,
    })
    await this.mirror(doc, { captions: captions.map(row) }, (doc.captions ?? []).map(row), req)
    return captions
  }

  /** Lists a video's caption tracks and mirrors them onto its document. */
  async syncCaptions(doc: VideoDoc, req: PayloadRequest): Promise<CaptionTrack[]> {
    return this.storeCaptions(doc, await this.captionsOf(doc).list(refOf(doc)), req)
  }

  /** Uploads a WebVTT track. Resolves the new track and the video's full list. */
  async uploadCaption(
    doc: VideoDoc,
    language: string,
    vtt: Blob | string,
    req: PayloadRequest,
  ): Promise<{ caption: CaptionTrack; captions: CaptionTrack[] }> {
    const captions = this.captionsOf(doc)
    this.providers.require(this.providerFor(doc), 'uploading caption files', Boolean(captions.upload))
    const caption = await captions.upload!(refOf(doc), language, vtt, {
      publicUrl: () => this.publishCaptionSource(language, vtt, req),
    })
    return { caption, captions: await this.syncCaptions(doc, req) }
  }

  /**
   * Stores a caption file in Payload's KV store and returns a signed URL that serves it without a
   * session until it expires (`GET /api/<collection>/caption-source/<id>.vtt`). For providers that
   * import captions from a URL (Mux).
   */
  async publishCaptionSource(language: string, vtt: Blob | string, req: PayloadRequest): Promise<string> {
    const base = req.payload.config.serverURL || (req.url ? new URL(req.url).origin : '')
    if (!/^https?:\/\//.test(base)) {
      throw httpError(500, `[${PKG}] set \`serverURL\` in your Payload config: the provider fetches caption files from it`)
    }
    const kv = req.payload.kv
    const now = Math.floor(Date.now() / 1000)
    // Drop expired files first, so the store doesn't grow.
    for (const key of (await kv.keys()).filter((k) => k.startsWith(CAPTION_SOURCE_KV_PREFIX))) {
      const entry = await kv.get<CaptionSourceEntry>(key).catch(() => null)
      if (!entry || entry.expires < now) {
        await kv.delete(key).catch(() => undefined)
      }
    }
    const id = randomBytes(16).toString('hex')
    const expires = now + CAPTION_SOURCE_TTL_SECONDS
    const text = typeof vtt === 'string' ? vtt : await vtt.text()
    await kv.set(CAPTION_SOURCE_KV_PREFIX + id, { expires, language, text } satisfies CaptionSourceEntry)
    const sig = captionSourceSignature(req.payload.secret, id, expires)
    const api = req.payload.config.routes?.api ?? '/api'
    return `${base.replace(/\/+$/, '')}${api}/${this.collectionSlug}/caption-source/${id}.vtt?expires=${expires}&sig=${sig}`
  }

  /** The caption file behind a signed caption-source URL, or null when the signature or expiry is wrong. */
  async readCaptionSource(
    args: { expires: string | undefined; id: string; sig: string | undefined },
    req: PayloadRequest,
  ): Promise<null | string> {
    const expires = Number(args.expires)
    if (!/^[a-f0-9]{32}$/.test(args.id) || !Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || !args.sig) {
      return null
    }
    const expected = Buffer.from(captionSourceSignature(req.payload.secret, args.id, expires))
    const given = Buffer.from(args.sig)
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return null
    }
    const entry = await req.payload.kv.get<CaptionSourceEntry>(CAPTION_SOURCE_KV_PREFIX + args.id)
    return entry && entry.expires === expires ? entry.text : null
  }

  /** Starts automatic caption generation. Resolves the new track and the video's full list. */
  async generateCaption(doc: VideoDoc, language: string, req: PayloadRequest): Promise<{ caption: CaptionTrack; captions: CaptionTrack[] }> {
    const captions = this.captionsOf(doc)
    this.providers.require(this.providerFor(doc), 'generating captions', Boolean(captions.generate))
    const caption = await captions.generate!(refOf(doc), language)
    return { caption, captions: await this.syncCaptions(doc, req) }
  }

  async deleteCaption(doc: VideoDoc, language: string, req: PayloadRequest): Promise<CaptionTrack[]> {
    await this.captionsOf(doc).remove(refOf(doc), language)
    return this.syncCaptions(doc, req)
  }

  // ---------------------------------------------------------------------------
  // Audio tracks
  // ---------------------------------------------------------------------------

  /** Whether a provider's audio tracks are served (the provider has them and `audioTracks` isn't `false`). */
  audioTracksEnabled(provider: VideoProvider): boolean {
    return this.options.audioTracks.enabled && Boolean(provider.capabilities.audioTracks && provider.audioTracks)
  }

  private audioOf(doc: VideoDoc): NonNullable<VideoProvider['audioTracks']> {
    const provider = this.providerFor(doc)
    if (!this.options.audioTracks.enabled) {
      throw httpError(404, 'Audio tracks are turned off (`audioTracks: false`)')
    }
    this.providers.require(provider, 'audio tracks', Boolean(provider.audioTracks))
    return provider.audioTracks!
  }

  private async storeAudioTracks(doc: VideoDoc, tracks: AudioTrack[], req: PayloadRequest): Promise<AudioTrack[]> {
    const row = (t: NonNullable<VideoDoc['audioTracks']>[number]) => ({
      isDefault: Boolean(t.isDefault),
      label: t.label ?? null,
      language: t.language ?? null,
      status: t.status ?? null,
      trackId: t.trackId,
    })
    const next = tracks.map((t) => row({ isDefault: t.default, label: t.label, language: t.language, status: t.status, trackId: t.id }))
    await this.mirror(doc, { audioTracks: next }, (doc.audioTracks ?? []).map(row), req)
    return tracks
  }

  /** Lists a video's extra audio tracks and mirrors them onto its document. */
  async syncAudioTracks(doc: VideoDoc, req: PayloadRequest): Promise<AudioTrack[]> {
    return this.storeAudioTracks(doc, await this.audioOf(doc).list(refOf(doc)), req)
  }

  /** Validates a track name: 1–100 characters, unique on the video. */
  private audioLabel(doc: VideoDoc, label: string | undefined, trackId?: string): string {
    const value = label?.trim()
    if (!value || value.length > 100) {
      throw httpError(400, '`label` must be 1 to 100 characters')
    }
    if ((doc.audioTracks ?? []).some((t) => t.trackId !== trackId && t.label === value)) {
      throw httpError(409, `This video already has an audio track named "${value}"`)
    }
    return value
  }

  /**
   * Adds an audio track the provider downloads from `url`, or from a file of `audioTracks.sourceCollection`
   * (`source`: its id). Resolves the new track and the video's full list.
   */
  async addAudioTrack(
    doc: VideoDoc,
    input: { label: string; language?: string; source?: number | string; url?: string },
    req: PayloadRequest,
  ): Promise<{ audioTrack: AudioTrack; audioTracks: AudioTrack[] }> {
    const audio = this.audioOf(doc)
    const label = this.audioLabel(doc, input.label)
    const provider = this.providerFor(doc)
    if ((provider.capabilities.audioTracks || { language: false }).language && !input.language) {
      throw httpError(400, `${provider.label} needs a \`language\` for audio tracks`)
    }
    const url = input.source !== undefined && input.source !== '' ? await this.audioSourceUrl(input.source, req) : input.url
    if (!url || !/^https?:\/\/\S+$/.test(url)) {
      throw httpError(400, 'An http(s) `url` of the audio file (or a `source` file) is required')
    }
    const audioTrack = await audio.add(refOf(doc), { label, language: input.language || undefined, url })
    return { audioTrack, audioTracks: await this.syncAudioTracks(doc, req) }
  }

  /** The URL the provider downloads a `sourceCollection` file from. The caller must be able to read the file. */
  private async audioSourceUrl(id: number | string, req: PayloadRequest): Promise<string> {
    const { sourceCollection, sourceUrl } = this.options.audioTracks
    if (!sourceCollection) {
      throw httpError(400, 'Set `audioTracks.sourceCollection` to add audio tracks from uploaded files')
    }
    const file = (await req.payload
      // Editors may only use files they can read; server code without a user isn't limited.
      .findByID({ id, collection: sourceCollection as never, depth: 0, overrideAccess: !req.user, req, ...(req.user ? { user: req.user } : {}) })
      .catch(() => null)) as null | Record<string, unknown>
    if (!file) {
      throw httpError(404, 'Audio file not found')
    }
    const url = absoluteUrl((sourceUrl && (await sourceUrl({ doc: file, req }))) || String(file.url ?? ''), req)
    if (!url) {
      throw httpError(500, `[${PKG}] set \`serverURL\` in your Payload config: the provider downloads audio files from it`)
    }
    return url
  }

  /** Renames a track or makes it the default (it can't be unset, only moved), as far as the provider allows. */
  async updateAudioTrack(
    doc: VideoDoc,
    trackId: string,
    patch: { default?: true; label?: string },
    req: PayloadRequest,
  ): Promise<{ audioTrack: AudioTrack; audioTracks: AudioTrack[] }> {
    const audio = this.audioOf(doc)
    const provider = this.providerFor(doc)
    const caps = provider.capabilities.audioTracks || { rename: false, setDefault: false }
    const change: { default?: true; label?: string } = {}
    if (patch.label !== undefined) {
      this.providers.require(provider, 'renaming audio tracks', caps.rename)
      change.label = this.audioLabel(doc, patch.label, trackId)
    }
    if (patch.default !== undefined) {
      this.providers.require(provider, 'default audio tracks', caps.setDefault)
      if (patch.default !== true) {
        throw httpError(400, 'A default track can only be replaced: make another track the default')
      }
      change.default = true
    }
    if (!Object.keys(change).length) {
      throw httpError(400, 'Nothing to change: pass `label` or `default`')
    }
    const audioTrack = await audio.update!(refOf(doc), trackId, change)
    return { audioTrack, audioTracks: await this.syncAudioTracks(doc, req) }
  }

  /** Deletes an extra audio track. Resolves the video's remaining tracks. */
  async deleteAudioTrack(doc: VideoDoc, trackId: string, req: PayloadRequest): Promise<AudioTrack[]> {
    await this.audioOf(doc).remove(refOf(doc), trackId)
    return this.syncAudioTracks(doc, req)
  }

  private downloadsOf(doc: VideoDoc): NonNullable<VideoProvider['downloads']> {
    const provider = this.providerFor(doc)
    this.providers.require(provider, 'managing downloads', Boolean(provider.downloads))
    return provider.downloads!
  }

  private async storeDownloads(doc: VideoDoc, downloads: Downloads, req: PayloadRequest): Promise<Downloads> {
    const next = {
      audio: downloads.audio?.status ?? null,
      audioPercent: downloads.audio?.percent ?? null,
      mp4: downloads.default?.status ?? null,
      mp4Percent: downloads.default?.percent ?? null,
    }
    const stored = doc.downloads ?? {}
    const current = {
      audio: stored.audio ?? null,
      audioPercent: stored.audioPercent ?? null,
      mp4: stored.mp4 ?? null,
      mp4Percent: stored.mp4Percent ?? null,
    }
    await this.mirror(doc, { downloads: next }, current, req)
    return downloads
  }

  /** Reads a video's downloads and mirrors their state onto its document. */
  async syncDownloads(doc: VideoDoc, req: PayloadRequest): Promise<Downloads> {
    return this.storeDownloads(doc, await this.downloadsOf(doc).list(refOf(doc)), req)
  }

  async createDownload(doc: VideoDoc, type: DownloadType, req: PayloadRequest): Promise<Downloads> {
    return this.storeDownloads(doc, await this.downloadsOf(doc).create(refOf(doc), type), req)
  }

  async deleteDownload(doc: VideoDoc, type: DownloadType, req: PayloadRequest): Promise<Downloads> {
    await this.downloadsOf(doc).remove(refOf(doc), type)
    return this.syncDownloads(doc, req)
  }

  // ---------------------------------------------------------------------------
  // Access helpers
  // ---------------------------------------------------------------------------

  /**
   * Viewing stats of a video, from its provider: a named range (`7d`, `30d`, `90d`; default `30d`) or
   * `from`/`to`, by day or hour. Results are cached for `stats.cacheSeconds`. Metrics the provider
   * doesn't report are absent, and `definitions` says what the numbers mean.
   */
  async stats(docOrId: number | string | VideoDoc, options: StatsOptions = {}, reqArg?: PayloadRequest): Promise<VideoStatsResult> {
    const req = await this.resolveReq(reqArg)
    const doc = typeof docOrId === 'object' ? docOrId : await this.findDoc(docOrId, req)
    if (!doc.assetId) {
      throw httpError(409, 'This video has not been uploaded yet')
    }
    const provider = this.providerFor(doc)
    const ref = { assetId: doc.assetId, playbackId: doc.playbackId }
    return this.cachedStats(provider, doc.assetId, options, req, (query) => provider.stats!.video(ref, query))
  }

  /** Whether a provider serves viewing stats: it reports them, and the plugin options don't turn them off. */
  statsEnabled(provider: VideoProvider): boolean {
    const { enabled, providers } = this.options.stats
    return enabled && Boolean(provider.capabilities.stats && provider.stats) && (!providers || providers.includes(provider.id))
  }

  /** Library-wide viewing stats of a provider (default: the default provider). See `stats()`. */
  async libraryStats(options: { provider?: string } & StatsOptions = {}, reqArg?: PayloadRequest): Promise<VideoStatsResult> {
    const req = await this.resolveReq(reqArg)
    const provider = this.providers.get(options.provider ?? this.providers.defaultId)
    const capability = provider.capabilities.stats
    this.providers.require(provider, 'library-wide viewing stats', Boolean(capability && capability.library))
    return this.cachedStats(provider, '*', options, req, (query) => provider.stats!.library!(query))
  }

  private async cachedStats(
    provider: VideoProvider,
    target: string,
    options: StatsOptions,
    req: PayloadRequest,
    fetchStats: (query: StatsQuery) => Promise<VideoStats>,
  ): Promise<VideoStatsResult> {
    if (!this.statsEnabled(provider)) {
      throw this.options.stats.enabled && provider.stats
        ? httpError(404, `Viewing stats are turned off for ${provider.label} (\`stats.providers\`)`)
        : this.options.stats.enabled
          ? new UnsupportedFeatureError(provider.label || provider.id, 'viewing stats')
          : httpError(404, 'Viewing stats are turned off (`stats: false`)')
    }
    const capability = provider.capabilities.stats as Exclude<StatsCapability, false>
    const range = options.range ?? (options.from ? undefined : this.options.stats.defaultRange)
    const { clamped, query } = resolveStatsQuery({ ...options, range }, capability)
    const ttl = this.options.stats.cacheSeconds
    // Named ranges end "now", so they share an entry until it expires; explicit dates have their own.
    const span = options.from ? `${query.from.toISOString()}_${query.to.toISOString()}` : range!
    const key = `${STATS_KV_PREFIX}${provider.id}:${target}:${query.granularity}:${span}`
    if (ttl > 0 && !options.refresh) {
      const hit = await req.payload.kv.get<CachedStats>(key).catch(() => null)
      if (hit && Date.now() - Date.parse(hit.fetchedAt) < ttl * 1000) {
        return { ...hit.stats, cached: true, clamped: hit.clamped, fetchedAt: hit.fetchedAt, provider: provider.id }
      }
    }
    const stats = await fetchStats(query)
    const fetchedAt = new Date().toISOString()
    if (ttl > 0) {
      // Awaited (a background write can be cut off on serverless hosts, and the next request would miss
      // the cache); a failed write still returns the stats.
      try {
        await req.payload.kv.set(key, { clamped, fetchedAt, stats } satisfies CachedStats)
      } catch (err) {
        req.payload.logger.debug({ err, msg: `[${PKG}] could not cache stats` })
      }
    }
    return { ...stats, cached: false, clamped, fetchedAt, provider: provider.id }
  }

  async checkExtraAccess(fn: undefined | VideoAccess, req: PayloadRequest, doc?: VideoDoc): Promise<boolean> {
    if (!fn) {
      return true
    }
    return Boolean(await fn({ doc, req }))
  }
}

/** Returns the plugin's server-side API for a Payload instance. */
export const getVideo = (payload: Payload): VideoService => {
  const service = (payload.config.custom as Record<string, unknown> | undefined)?.[SERVICE_KEY]
  // Duck-typed (not instanceof) so it survives duplicated module instances in bundlers.
  if (!service || typeof service !== 'object' || typeof (service as VideoService).getPlayback !== 'function') {
    throw new Error(`[${PKG}] plugin is not installed (or is disabled) on this Payload config`)
  }
  const typed = service as VideoService
  typed.attach(payload)
  return typed
}
