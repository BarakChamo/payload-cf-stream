import type { Payload, PayloadRequest, Where } from 'payload'

import type { StreamAccessRule, StreamCaption, StreamDownloads, StreamDownloadType, StreamVideo } from './cloudflare/types.js'
import type {
  CFStreamAccess,
  CFStreamPlayback,
  AdoptExistingResult,
  CFStreamVideoDoc,
  CreateUploadResult,
  ResolvedCFStreamOptions,
  SyncPendingResult,
} from './types.js'

import { CloudflareStreamError, StreamClient } from './cloudflare/client.js'
import { MAX_TOKEN_TTL_SECONDS, signStreamToken } from './cloudflare/signing.js'
import { buildPlaybackUrls, downloadUrl, extractCustomerCode } from './cloudflare/urls.js'
import { normalizeVideoError } from './cloudflare/webhook.js'
import { createLocalRequest } from './utils/localReq.js'

/** `req.context` flag that stops the plugin's afterChange hook from pushing changes back to Cloudflare. */
export const SKIP_SYNC_CONTEXT_KEY = 'cfStreamSkipSync'
/** Key used to store the service on `config.custom`. */
export const SERVICE_KEY = 'payloadCFStream'

type DocData = Partial<Omit<CFStreamVideoDoc, 'id'>>

const toNumberOrNull = (value: unknown, { positive = false } = {}): null | number => {
  const n = typeof value === 'string' ? Number.parseFloat(value) : typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(n)) {
    return null
  }
  if (positive ? n <= 0 : n < 0) {
    return null
  }
  return n
}

/** Maps a Cloudflare video object onto the plugin's document fields. */
export const videoToDocData = (video: StreamVideo): DocData => {
  const error = normalizeVideoError(video)
  const state = video.status?.state ?? null
  const pct = toNumberOrNull(video.status?.pctComplete)
  return {
    allowedOrigins: video.allowedOrigins ?? [],
    cloudflare: video as unknown as Record<string, unknown>,
    creator: video.creator ?? null,
    duration: toNumberOrNull(video.duration),
    encodingProgress: state === 'ready' ? 100 : pct,
    error: { code: error.code ?? null, message: error.text ?? null },
    height: toNumberOrNull(video.input?.height, { positive: true }),
    lastSyncedAt: new Date().toISOString(),
    readyAt: video.readyToStreamAt ?? null,
    readyToStream: Boolean(video.readyToStream),
    requireSignedURLs: Boolean(video.requireSignedURLs),
    size: toNumberOrNull(video.size, { positive: true }),
    status: state,
    streamUID: video.uid,
    thumbnailTimestampPct: toNumberOrNull(video.thumbnailTimestampPct),
    uploadedAt: video.uploaded ?? null,
    width: toNumberOrNull(video.input?.width, { positive: true }),
  }
}

const docTitle = (doc: Pick<CFStreamVideoDoc, 'title'> | undefined, fallback?: string) =>
  (doc?.title && String(doc.title)) || fallback || undefined

/**
 * Server-side API for the plugin. Retrieve it with `getCFStream(payload)`.
 */
export class CFStreamService {
  readonly client: StreamClient
  readonly options: ResolvedCFStreamOptions
  private customerCode?: string

  constructor(options: ResolvedCFStreamOptions) {
    this.options = options
    this.client = new StreamClient({
      accountId: options.accountId || 'disabled',
      apiBaseUrl: options.apiBaseUrl,
      apiToken: options.apiToken || 'disabled',
      fetch: options.fetch,
    })
    this.customerCode = options.customerCode
  }

  private payload?: Payload

  get collectionSlug(): string {
    return this.options.collectionSlug
  }

  /** Called on init so server-API calls can omit `req`. */
  attach(payload: Payload): void {
    this.payload = payload
  }

  private async resolveReq(req?: PayloadRequest): Promise<PayloadRequest> {
    if (req) {
      return req
    }
    if (!this.payload) {
      throw new Error('[payload-cf-stream] Payload is not initialised yet – pass `req` explicitly')
    }
    return createLocalRequest(this.payload)
  }

  // ---------------------------------------------------------------------------
  // Customer code
  // ---------------------------------------------------------------------------

  /** Remembers the customer code from any Cloudflare video payload. */
  learnCustomerCode(video: null | Partial<StreamVideo> | Record<string, unknown> | undefined): void {
    if (this.customerCode || !video) {
      return
    }
    const v = video as Partial<StreamVideo>
    const code =
      extractCustomerCode(v.playback?.hls) ?? extractCustomerCode(v.preview) ?? extractCustomerCode(v.thumbnail)
    if (code) {
      this.customerCode = code
    }
  }

  /** Resolves the customer code: options → cache → stored doc payload → Cloudflare API lookup. */
  async getCustomerCode(hint?: CFStreamVideoDoc | null): Promise<string> {
    if (this.options.deliveryBaseUrl) {
      return this.options.deliveryBaseUrl
    }
    if (this.customerCode) {
      return this.customerCode
    }
    this.learnCustomerCode(hint?.cloudflare)
    if (this.customerCode) {
      return this.customerCode
    }
    if (hint?.streamUID) {
      this.learnCustomerCode(await this.client.getVideo(hint.streamUID))
    }
    if (!this.customerCode) {
      const [first] = await this.client.listVideos({ limit: 1 })
      this.learnCustomerCode(first)
    }
    if (!this.customerCode) {
      throw new Error(
        '[payload-cf-stream] Could not determine your Cloudflare Stream customer code. Set the `customerCode` option.',
      )
    }
    return this.customerCode
  }

  // ---------------------------------------------------------------------------
  // Documents
  // ---------------------------------------------------------------------------

  async findDoc(id: number | string, req: PayloadRequest, overrideAccess = true): Promise<CFStreamVideoDoc> {
    return (await req.payload.findByID({
      id,
      collection: this.collectionSlug as never,
      depth: 0,
      overrideAccess,
      req,
    })) as unknown as CFStreamVideoDoc
  }

  async findDocByUID(uid: string, req: PayloadRequest): Promise<CFStreamVideoDoc | null> {
    const { docs } = await req.payload.find({
      collection: this.collectionSlug as never,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      where: { streamUID: { equals: uid } },
    })
    return (docs[0] as unknown as CFStreamVideoDoc | undefined) ?? null
  }

  /** Updates a doc without triggering a push back to Cloudflare. */
  async updateDocSilently(id: number | string, data: DocData, req: PayloadRequest): Promise<CFStreamVideoDoc> {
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
      })) as unknown as CFStreamVideoDoc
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

  private scheduledDeletion(): string | undefined {
    const days = this.options.upload.scheduledDeletionDays
    return days ? new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z') : undefined
  }

  private uploadExpiry(): string {
    return new Date(Date.now() + this.options.upload.expiryMinutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  }

  /**
   * Creates a Cloudflare upload URL for a browser (or any client) and a document to track it.
   * Pass `id` to replace the video of an existing document.
   */
  async createUpload(args: {
    data?: DocData
    filename?: string
    id?: number | string
    maxDurationSeconds?: number
    /** The current request (pass it inside hooks/endpoints to share the transaction). */
    req?: PayloadRequest
    requireSignedURLs?: boolean
    size: number
  }): Promise<CreateUploadResult> {
    const { id, size } = args
    const req = await this.resolveReq(args.req)
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error('size must be a positive number of bytes')
    }
    const existing = id !== undefined ? await this.findDoc(id, req) : undefined
    const title = args.data?.title || docTitle(existing) || args.filename?.replace(/\.[^.]+$/, '') || 'Untitled video'
    const requireSignedURLs =
      args.requireSignedURLs ?? existing?.requireSignedURLs ?? this.options.upload.requireSignedURLs
    const allowedOrigins = args.data?.allowedOrigins ?? existing?.allowedOrigins ?? this.options.upload.allowedOrigins
    const maxDurationSeconds = Math.min(
      args.maxDurationSeconds ?? this.options.upload.maxDurationSeconds,
      this.options.upload.maxDurationSeconds,
    )
    const creator = this.creatorFor(req)
    const expiry = this.uploadExpiry()

    let uid: string
    let uploadURL: string
    let method: CreateUploadResult['method']
    if (size > this.options.upload.directUploadMaxBytes) {
      const tus = await this.client.createTusUpload({
        allowedOrigins: allowedOrigins?.length ? allowedOrigins : undefined,
        creator,
        expiry,
        maxDurationSeconds,
        name: title,
        requireSignedURLs,
        scheduledDeletion: this.scheduledDeletion(),
        thumbnailTimestampPct: this.options.upload.thumbnailTimestampPct,
        uploadLength: size,
        watermarkUID: this.options.upload.watermarkUID,
      })
      uid = tus.uid
      uploadURL = tus.location
      method = 'tus'
    } else {
      const direct = await this.client.createDirectUpload({
        allowedOrigins: allowedOrigins?.length ? allowedOrigins : undefined,
        creator,
        expiry,
        maxDurationSeconds,
        meta: { name: title },
        requireSignedURLs,
        scheduledDeletion: this.scheduledDeletion(),
        thumbnailTimestampPct: this.options.upload.thumbnailTimestampPct,
        ...(this.options.upload.watermarkUID ? { watermark: { uid: this.options.upload.watermarkUID } } : {}),
      })
      uid = direct.uid
      uploadURL = direct.uploadURL
      method = 'post'
    }

    const docData: DocData = {
      ...args.data,
      allowedOrigins: allowedOrigins ?? [],
      cloudflare: null,
      creator: creator ?? null,
      duration: null,
      encodingProgress: null,
      error: { code: null, message: null },
      height: null,
      readyAt: null,
      readyToStream: false,
      requireSignedURLs,
      size,
      status: 'pendingupload',
      streamUID: uid,
      title,
      uploadedAt: null,
      width: null,
    }

    let doc: CFStreamVideoDoc
    try {
      if (existing) {
        // Keep the previous video until the replacement is ready (deleted in applyVideo), so a
        // cancelled/failed replacement upload never loses the original.
        const replacedStreamUID =
          existing.streamUID && existing.streamUID !== uid && existing.status === 'ready'
            ? existing.streamUID
            : (existing.replacedStreamUID ?? null)
        if (existing.streamUID && existing.streamUID !== uid && existing.streamUID !== replacedStreamUID) {
          // The previous upload never became ready – nothing worth keeping.
          await this.client.deleteVideo(existing.streamUID).catch(() => undefined)
        }
        doc = await this.updateDocSilently(
          existing.id,
          { ...docData, captions: [], downloads: {}, replacedStreamUID },
          req,
        )
      } else {
        const previous = req.context[SKIP_SYNC_CONTEXT_KEY]
        req.context[SKIP_SYNC_CONTEXT_KEY] = true
        try {
          doc = (await req.payload.create({
            collection: this.collectionSlug as never,
            context: { [SKIP_SYNC_CONTEXT_KEY]: true },
            data: docData as never,
            depth: 0,
            overrideAccess: true,
            req,
          })) as unknown as CFStreamVideoDoc
        } finally {
          req.context[SKIP_SYNC_CONTEXT_KEY] = previous
        }
      }
    } catch (err) {
      // Don't leave orphaned pending uploads around in Cloudflare
      await this.client.deleteVideo(uid).catch(() => undefined)
      throw err
    }

    return {
      id: doc.id,
      method,
      tusChunkSize: method === 'tus' ? this.options.upload.tusChunkSize : undefined,
      uid,
      uploadURL,
    }
  }

  /** Imports a video from a public URL (Cloudflare fetches it) and creates a document for it. */
  async importFromUrl(args: {
    data?: DocData
    req?: PayloadRequest
    requireSignedURLs?: boolean
    url: string
  }): Promise<CFStreamVideoDoc> {
    const req = await this.resolveReq(args.req)
    let parsed: URL
    try {
      parsed = new URL(args.url)
    } catch {
      throw new Error('url must be a valid absolute URL')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('url must use http or https')
    }
    const title =
      args.data?.title ||
      decodeURIComponent(parsed.pathname.split('/').pop() || '').replace(/\.[^.]+$/, '') ||
      'Imported video'
    const requireSignedURLs = args.requireSignedURLs ?? this.options.upload.requireSignedURLs
    const allowedOrigins = args.data?.allowedOrigins ?? this.options.upload.allowedOrigins
    const video = await this.client.uploadFromUrl({
      allowedOrigins: allowedOrigins.length ? allowedOrigins : undefined,
      creator: this.creatorFor(req),
      meta: { name: title },
      requireSignedURLs,
      scheduledDeletion: this.scheduledDeletion(),
      thumbnailTimestampPct: this.options.upload.thumbnailTimestampPct,
      url: parsed.toString(),
      ...(this.options.upload.watermarkUID ? { watermark: { uid: this.options.upload.watermarkUID } } : {}),
    })
    this.learnCustomerCode(video)
    return this.createDocForVideo(video, { ...args.data, title }, req)
  }

  /** Uploads a file from the server (Buffer/Uint8Array/Blob) and creates a document for it. */
  async uploadFile(args: {
    data?: DocData
    file: Blob | Uint8Array
    filename?: string
    req?: PayloadRequest
    requireSignedURLs?: boolean
  }): Promise<CFStreamVideoDoc> {
    const req = await this.resolveReq(args.req)
    const title = args.data?.title || args.filename?.replace(/\.[^.]+$/, '') || 'Untitled video'
    const allowedOrigins = args.data?.allowedOrigins ?? this.options.upload.allowedOrigins
    const video = await this.client.uploadFile(args.file, {
      allowedOrigins: allowedOrigins.length ? allowedOrigins : undefined,
      chunkSize: this.options.upload.tusChunkSize,
      creator: this.creatorFor(req),
      filename: args.filename,
      maxDurationSeconds: this.options.upload.maxDurationSeconds,
      meta: { name: title },
      requireSignedURLs: args.requireSignedURLs ?? this.options.upload.requireSignedURLs,
      scheduledDeletion: this.scheduledDeletion(),
      thumbnailTimestampPct: this.options.upload.thumbnailTimestampPct,
    })
    this.learnCustomerCode(video)
    return this.createDocForVideo(video, { ...args.data, title }, req)
  }

  private async createDocForVideo(
    video: StreamVideo,
    data: DocData,
    req: PayloadRequest,
    { deleteVideoOnFailure = true } = {},
  ): Promise<CFStreamVideoDoc> {
    const previous = req.context[SKIP_SYNC_CONTEXT_KEY]
    req.context[SKIP_SYNC_CONTEXT_KEY] = true
    try {
      return (await req.payload.create({
        collection: this.collectionSlug as never,
        context: { [SKIP_SYNC_CONTEXT_KEY]: true },
        data: { ...data, ...videoToDocData(video), title: data.title } as never,
        depth: 0,
        overrideAccess: true,
        req,
      })) as unknown as CFStreamVideoDoc
    } catch (err) {
      if (deleteVideoOnFailure) {
        await this.client.deleteVideo(video.uid).catch(() => undefined)
      }
      throw err
    } finally {
      req.context[SKIP_SYNC_CONTEXT_KEY] = previous
    }
  }

  // ---------------------------------------------------------------------------
  // Sync
  // ---------------------------------------------------------------------------

  /** Applies a Cloudflare video payload (from the API or a webhook) to its document. */
  async applyVideo(video: StreamVideo, req: PayloadRequest, doc?: CFStreamVideoDoc | null): Promise<CFStreamVideoDoc | null> {
    this.learnCustomerCode(video)
    const target = doc ?? (await this.findDocByUID(video.uid, req))
    if (!target) {
      return null
    }
    const data = videoToDocData(video)
    if (video.readyToStream && target.replacedStreamUID && target.replacedStreamUID !== video.uid) {
      if (this.options.deleteFromCloudflare) {
        await this.client.deleteVideo(target.replacedStreamUID).catch((err: unknown) => {
          req.payload.logger.warn({ err, msg: `[payload-cf-stream] failed to delete replaced video ${target.replacedStreamUID}` })
        })
      }
      data.replacedStreamUID = null
    }
    return this.updateDocSilently(target.id, data, req)
  }

  /** Re-fetches a video from Cloudflare and updates its document. */
  async sync(id: number | string, reqArg?: PayloadRequest): Promise<CFStreamVideoDoc> {
    const req = await this.resolveReq(reqArg)
    const doc = await this.findDoc(id, req)
    if (!doc.streamUID) {
      return doc
    }
    const video = await this.client.getVideo(doc.streamUID)
    return (await this.applyVideo(video, req, doc)) ?? doc
  }

  /**
   * Refreshes documents whose video is still processing (not `ready`/`error`), oldest update first.
   * Lets documents settle without webhooks. Videos that no longer exist on Cloudflare (e.g. an upload
   * URL that expired unused) are marked as `error` with code `notFound`.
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
          { streamUID: { exists: true } },
          { or: [{ status: { not_in: ['ready', 'error'] } }, { status: { exists: false } }] },
          ...(where ? [where] : []),
        ],
      },
    })
    const result: SyncPendingResult = { checked: 0, failed: 0, missing: 0 }
    for (const doc of docs as unknown as CFStreamVideoDoc[]) {
      if (!doc.streamUID) {
        continue
      }
      result.checked++
      try {
        const video = await this.client.getVideo(doc.streamUID)
        await this.applyVideo(video, req, doc)
      } catch (err) {
        if (err instanceof CloudflareStreamError && err.isNotFound) {
          result.missing++
          await this.updateDocSilently(
            doc.id,
            {
              error: { code: 'notFound', message: 'The video no longer exists on Cloudflare Stream' },
              lastSyncedAt: new Date().toISOString(),
              readyToStream: false,
              status: 'error',
            },
            req,
          )
        } else {
          result.failed++
          req.payload.logger.warn({ err, msg: `[payload-cf-stream] failed to sync video ${doc.streamUID}` })
        }
      }
    }
    return result
  }

  /**
   * Creates documents for videos that already exist in the Cloudflare account but aren't tracked yet
   * (e.g. when adopting an existing account). Existing documents are left untouched.
   */
  async adoptExisting({
    creator,
    req: reqArg,
  }: { creator?: string; req?: PayloadRequest } = {}): Promise<AdoptExistingResult> {
    const req = await this.resolveReq(reqArg)
    const result: AdoptExistingResult = { created: 0, skipped: 0 }
    const pageSize = 1000
    let before: string | undefined
    for (;;) {
      const page = await this.client.listVideos({ before, creator, limit: pageSize })
      for (const video of page) {
        if (await this.findDocByUID(video.uid, req)) {
          result.skipped++
          continue
        }
        this.learnCustomerCode(video)
        const name = typeof video.meta?.name === 'string' ? video.meta.name : undefined
        await this.createDocForVideo(video, { title: name || video.uid }, req, { deleteVideoOnFailure: false })
        result.created++
      }
      const last = page.at(-1)?.created
      if (page.length < pageSize || !last || last === before) {
        return result
      }
      before = last
    }
  }

  /** Pushes editable settings from a document to Cloudflare. */
  async pushSettings(doc: CFStreamVideoDoc, previousDoc?: CFStreamVideoDoc): Promise<StreamVideo | null> {
    if (!doc.streamUID) {
      return null
    }
    const settings: Record<string, unknown> = {}
    const changed = <K extends keyof CFStreamVideoDoc>(key: K) =>
      JSON.stringify(doc[key] ?? null) !== JSON.stringify(previousDoc?.[key] ?? null)

    if (changed('requireSignedURLs')) {
      settings.requireSignedURLs = Boolean(doc.requireSignedURLs)
    }
    if (changed('allowedOrigins')) {
      settings.allowedOrigins = doc.allowedOrigins ?? []
    }
    if (changed('thumbnailTimestampPct') && typeof doc.thumbnailTimestampPct === 'number') {
      settings.thumbnailTimestampPct = doc.thumbnailTimestampPct
    }
    if (changed('title') || changed('meta')) {
      settings.meta = { ...(doc.meta ?? {}), name: doc.title ?? undefined }
    }
    if (!Object.keys(settings).length) {
      return null
    }
    const video = await this.client.updateVideo(doc.streamUID, settings)
    this.learnCustomerCode(video)
    return video
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /**
   * Default lifetime of a playback token for a video, in seconds: `playback.expiresIn`, extended to
   * outlast the video when `playback.coverDuration` is on (capped at Cloudflare's 24-hour maximum).
   */
  tokenLifetime(doc: Pick<CFStreamVideoDoc, 'duration'>): number {
    const { coverDuration, expiresIn } = this.options.playback
    const duration = typeof doc.duration === 'number' && doc.duration > 0 ? doc.duration : 0
    const covering = coverDuration && duration ? Math.ceil(duration * coverDuration.factor + coverDuration.marginSeconds) : 0
    return Math.min(Math.max(expiresIn, covering), MAX_TOKEN_TTL_SECONDS)
  }

  /** Creates a signed playback token (self-signed when a signing key is configured). */
  async signToken(
    uid: string,
    opts: { accessRules?: StreamAccessRule[]; downloadable?: boolean; expiresIn?: number } = {},
  ): Promise<{ expiresAt: string; token: string }> {
    const expiresIn = Math.min(opts.expiresIn ?? this.options.playback.expiresIn, MAX_TOKEN_TTL_SECONDS)
    const accessRules = opts.accessRules ?? this.options.playback.accessRules
    const now = Math.floor(Date.now() / 1000)
    const expiresAt = new Date((now + expiresIn) * 1000).toISOString()
    if (this.options.signingKey) {
      const { jwk, keyId, pem } = this.options.signingKey
      const token = signStreamToken({
        accessRules,
        downloadable: opts.downloadable,
        expiresIn,
        keyId,
        now,
        videoUID: uid,
        ...(pem ? { pem } : { jwk: jwk! }),
      })
      return { expiresAt, token }
    }
    const token = await this.client.createToken(uid, {
      accessRules,
      downloadable: opts.downloadable,
      exp: now + expiresIn,
    })
    return { expiresAt, token }
  }

  /**
   * Builds playback URLs for a video document. Signed videos get a token when `sign` is true
   * (the default), otherwise `urls` is null.
   */
  async getPlayback(
    doc: CFStreamVideoDoc,
    opts: {
      accessRules?: StreamAccessRule[]
      downloadable?: boolean
      expiresIn?: number
      /** Only self-sign (never call Cloudflare's rate-limited /token endpoint). */
      localSigningOnly?: boolean
      sign?: boolean
    } = {},
  ): Promise<CFStreamPlayback> {
    if (!doc.streamUID) {
      throw new Error('This video has not been uploaded yet')
    }
    const base: Omit<CFStreamPlayback, 'signed' | 'urls'> = {
      readyToStream: Boolean(doc.readyToStream),
      requiresSignedURLs: Boolean(doc.requireSignedURLs),
      status: doc.status ?? null,
      uid: doc.streamUID,
    }
    const code = await this.getCustomerCode(doc)
    const mp4Ready = doc.downloads?.mp4 === 'ready'

    if (!doc.requireSignedURLs) {
      const urls = buildPlaybackUrls(code, doc.streamUID, {
        iframe: this.options.playback.iframe,
        thumbnail: this.options.playback.thumbnail,
      })
      return { ...base, signed: false, urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, doc.streamUID) } : {}) } }
    }

    const canSign = opts.sign !== false && (!opts.localSigningOnly || Boolean(this.options.signingKey))
    if (!canSign) {
      return { ...base, signed: false, urls: null }
    }
    const { expiresAt, token } = await this.signToken(doc.streamUID, {
      accessRules: opts.accessRules,
      downloadable: opts.downloadable ?? mp4Ready,
      expiresIn: opts.expiresIn ?? this.tokenLifetime(doc),
    })
    const urls = buildPlaybackUrls(code, token, {
      iframe: this.options.playback.iframe,
      thumbnail: this.options.playback.thumbnail,
    })
    return {
      ...base,
      expiresAt,
      signed: true,
      token,
      urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, token) } : {}) },
    }
  }

  // ---------------------------------------------------------------------------
  // Captions & downloads
  // ---------------------------------------------------------------------------

  async syncCaptions(doc: CFStreamVideoDoc, req: PayloadRequest): Promise<StreamCaption[]> {
    const captions = await this.client.listCaptions(doc.streamUID!)
    await this.updateDocSilently(
      doc.id,
      {
        captions: captions.map((c) => ({
          generated: Boolean(c.generated),
          label: c.label ?? null,
          language: c.language,
          status: c.status ?? 'ready',
        })),
      },
      req,
    )
    return captions
  }

  async syncDownloads(doc: CFStreamVideoDoc, req: PayloadRequest, downloads?: StreamDownloads): Promise<StreamDownloads> {
    let current = downloads ?? (await this.client.getDownloads(doc.streamUID!))
    if (downloads) {
      // POST responses only include the created type – merge with the full state.
      current = { ...(await this.client.getDownloads(doc.streamUID!).catch(() => ({}))), ...downloads }
    }
    await this.updateDocSilently(
      doc.id,
      {
        downloads: {
          audio: current.audio?.status ?? null,
          audioPercent: current.audio?.percentComplete ?? null,
          mp4: current.default?.status ?? null,
          mp4Percent: current.default?.percentComplete ?? null,
        },
      },
      req,
    )
    return current
  }

  async createDownload(doc: CFStreamVideoDoc, type: StreamDownloadType, req: PayloadRequest): Promise<StreamDownloads> {
    const created = await this.client.createDownload(doc.streamUID!, type)
    return this.syncDownloads(doc, req, created)
  }

  async deleteDownload(doc: CFStreamVideoDoc, type: StreamDownloadType, req: PayloadRequest): Promise<StreamDownloads> {
    await this.client.deleteDownload(doc.streamUID!, type)
    return this.syncDownloads(doc, req)
  }

  // ---------------------------------------------------------------------------
  // Access helpers
  // ---------------------------------------------------------------------------

  async checkExtraAccess(fn: CFStreamAccess | undefined, req: PayloadRequest, doc?: CFStreamVideoDoc): Promise<boolean> {
    if (!fn) {
      return true
    }
    return Boolean(await fn({ doc, req }))
  }
}

/** Returns the plugin's server-side API for a Payload instance. */
export const getCFStream = (payload: Payload): CFStreamService => {
  // (attach lazily so `req` can be omitted even if onInit ordering differs)
  const service = (payload.config.custom as Record<string, unknown> | undefined)?.[SERVICE_KEY]
  // Duck-typed (not instanceof) so it survives duplicated module instances in bundlers.
  if (!service || typeof service !== 'object' || typeof (service as CFStreamService).getPlayback !== 'function') {
    throw new Error('[payload-cf-stream] plugin is not installed (or is disabled) on this Payload config')
  }
  const typed = service as CFStreamService
  typed.attach(payload)
  return typed
}
