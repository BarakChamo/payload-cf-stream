import type {
  CopyFromUrlRequest,
  CreateTokenRequest,
  DirectUploadRequest,
  DirectUploadResult,
  ListVideosQuery,
  StreamApiEnvelope,
  StreamApiMessage,
  StreamAudioTrack,
  StreamCaption,
  StreamDownloads,
  StreamDownloadType,
  StreamSigningKey,
  StreamStorageUsage,
  StreamVideo,
  StreamVideoSettings,
  StreamWatermark,
  StreamWatermarkSettings,
  StreamWebhook,
  TusUploadRequest,
  TusUploadResult,
} from './types.js'

import { ProviderError } from '../../core/errors.js'
import { encodeTusMetadata, normalizeTusChunkSize } from './tus.js'

export const DEFAULT_API_BASE_URL = 'https://api.cloudflare.com/client/v4'
/** Cloudflare's limit for basic (single POST) uploads. */
export const BASIC_UPLOAD_MAX_BYTES = 200 * 1024 * 1024
/** The longest `maxDurationSeconds` Cloudflare accepts; reserved by server uploads that don't set one. */
export const UPLOAD_MAX_DURATION_SECONDS = 36_000

/** Options of {@link StreamClient.uploadFile}. */
export type UploadFileOptions = {
  /** tus chunk size for files over 200MB. */
  chunkSize?: number
  /** RFC3339 timestamp after which Cloudflare stops accepting the file (Cloudflare's default: 30 minutes). */
  expiry?: string
  /** Filename sent with the file; also the video's `meta.name` unless `meta.name` is set. */
  filename?: string
  /** A watermark profile applied while encoding. */
  watermark?: { uid: string }
} & StreamVideoSettings

/** Whether `meta` has keys besides `name` (tus `Upload-Metadata` carries only the name). */
export const hasCustomMeta = (meta: Record<string, unknown> | undefined): boolean =>
  Boolean(meta && Object.keys(meta).some((key) => key !== 'name'))

export type StreamClientOptions = {
  accountId: string
  /** Override the API base URL (used by tests / proxies). */
  apiBaseUrl?: string
  apiToken: string
  /** Custom fetch implementation. Defaults to global fetch. */
  fetch?: typeof fetch
  /** How many times to retry 429 / 5xx responses. Default 3. */
  maxRetries?: number
  /** Base delay for exponential backoff in ms. Default 500. */
  retryBaseDelayMs?: number
}

export class CloudflareStreamError extends ProviderError {
  readonly errors: StreamApiMessage[]

  constructor(message: string, status: number, errors: StreamApiMessage[] = []) {
    super(message, { details: errors, provider: 'cloudflare', status })
    this.name = 'CloudflareStreamError'
    this.errors = errors
  }

  /** True when Cloudflare reports the resource doesn't exist. */
  override get isNotFound(): boolean {
    return this.status === 404 || this.errors.some((e) => e.code === 10003 || /not found/i.test(e.message))
  }
}

type RequestOptions = {
  body?: BodyInit | null
  headers?: Record<string, string>
  json?: unknown
  method?: string
  query?: Record<string, boolean | number | string | undefined>
  /** Return the raw Response instead of unwrapping the JSON envelope. */
  raw?: boolean
}

/** Formats Cloudflare errors, appending the (often more useful) `messages` details. */
const describeMessages = (errors: StreamApiMessage[], messages: StreamApiMessage[]): string => {
  const parts = errors.map((e) => `${e.code}: ${e.message}`)
  for (const m of messages) {
    if (!errors.some((e) => e.message === m.message)) {
      parts.push(m.message)
    }
  }
  return parts.join('; ')
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Minimal, dependency-free client for the Cloudflare Stream REST API.
 */
export class StreamClient {
  readonly accountId: string
  readonly apiBaseUrl: string
  private readonly apiToken: string
  private readonly fetchImpl: typeof fetch
  private readonly maxRetries: number
  private readonly retryBaseDelayMs: number

  constructor(options: StreamClientOptions) {
    if (!options.accountId) {
      throw new Error('StreamClient: accountId is required')
    }
    if (!options.apiToken) {
      throw new Error('StreamClient: apiToken is required')
    }
    this.accountId = options.accountId
    this.apiToken = options.apiToken
    this.apiBaseUrl = (options.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
    this.fetchImpl = options.fetch ?? ((...args) => globalThis.fetch(...args))
    this.maxRetries = options.maxRetries ?? 3
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
  }

  /** Base URL for this account's Stream endpoints. */
  get streamUrl(): string {
    return `${this.apiBaseUrl}/accounts/${encodeURIComponent(this.accountId)}/stream`
  }

  // ---------------------------------------------------------------------------
  // Low-level request helpers
  // ---------------------------------------------------------------------------

  async request(path: string, options: RequestOptions & { raw: true }): Promise<Response>
  async request<T>(path: string, options?: RequestOptions): Promise<T>
  async request<T>(path: string, options: RequestOptions = {}): Promise<Response | T> {
    const url = new URL(`${this.streamUrl}${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value))
      }
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      ...options.headers,
    }
    let body = options.body
    if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.json)
    }

    const method = (options.method ?? 'GET').toUpperCase()
    // Network failures are retried only for idempotent requests (a retried POST could create duplicates).
    const idempotent = ['DELETE', 'GET', 'HEAD', 'PUT'].includes(method)
    let attempt = 0
    while (true) {
      let response: Response
      try {
        response = await this.fetchImpl(url, { body, headers, method })
      } catch (err) {
        if (idempotent && attempt < this.maxRetries) {
          attempt++
          await sleep(this.retryBaseDelayMs * 2 ** (attempt - 1))
          continue
        }
        const cause = err as Error & { cause?: { code?: string; message?: string } }
        const detail = cause.cause?.code ?? cause.cause?.message ?? cause.message
        throw new CloudflareStreamError(`Could not reach the Cloudflare Stream API (${method} ${url.pathname}): ${detail}`, 0)
      }
      // 5xx is retried only when repeating is safe: a POST may have created the video already.
      const retryable = response.status === 429 || (response.status >= 500 && (idempotent || response.status === 503))
      if (retryable && attempt < this.maxRetries) {
        attempt++
        const retryAfter = Number(response.headers.get('retry-after'))
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 30_000)
            : this.retryBaseDelayMs * 2 ** (attempt - 1)
        await response.body?.cancel().catch(() => undefined)
        await sleep(delay)
        continue
      }
      if (options.raw) {
        if (!response.ok) {
          throw await this.toError(response)
        }
        return response
      }
      return this.unwrap<T>(response)
    }
  }

  private async toError(response: Response): Promise<CloudflareStreamError> {
    let errors: StreamApiMessage[] = []
    let messages: StreamApiMessage[] = []
    let text = ''
    try {
      text = await response.text()
      const parsed = JSON.parse(text) as Partial<StreamApiEnvelope<unknown>>
      errors = parsed.errors ?? []
      messages = parsed.messages ?? []
    } catch {
      // non-JSON error body
    }
    const detail = errors.length ? describeMessages(errors, messages) : text.slice(0, 200)
    return new CloudflareStreamError(
      `Cloudflare Stream API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
      response.status,
      errors,
    )
  }

  private async unwrap<T>(response: Response): Promise<T> {
    if (!response.ok) {
      throw await this.toError(response)
    }
    const text = await response.text()
    if (!text) {
      return undefined as T
    }
    let envelope: StreamApiEnvelope<T>
    try {
      envelope = JSON.parse(text) as StreamApiEnvelope<T>
    } catch {
      // Some endpoints (e.g. caption VTT) return plain text
      return text as T
    }
    if (envelope && typeof envelope === 'object' && 'success' in envelope) {
      if (!envelope.success) {
        const detail = describeMessages(envelope.errors ?? [], envelope.messages ?? [])
        throw new CloudflareStreamError(
          `Cloudflare Stream API error${detail ? `: ${detail}` : ''}`,
          response.status,
          envelope.errors ?? [],
        )
      }
      return envelope.result
    }
    return envelope as T
  }

  // ---------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------

  /** Creates a one-time URL for a basic (≤200MB) browser upload. */
  createDirectUpload(body: DirectUploadRequest): Promise<DirectUploadResult> {
    return this.request<DirectUploadResult>('/direct_upload', { json: body, method: 'POST' })
  }

  /**
   * Creates a tus upload on behalf of an end user (`direct_user=true`) and returns the one-time
   * upload URL. The client then PATCHes chunks to `location` without credentials.
   */
  async createTusUpload(input: TusUploadRequest): Promise<TusUploadResult> {
    if (!(input.uploadLength > 0)) {
      throw new Error('createTusUpload: uploadLength must be a positive number of bytes')
    }
    const headers: Record<string, string> = {
      'Tus-Resumable': '1.0.0',
      'Upload-Length': String(input.uploadLength),
    }
    const metadata = encodeTusMetadata({
      allowedorigins: input.allowedOrigins?.length ? input.allowedOrigins.join(',') : undefined,
      expiry: input.expiry,
      maxdurationseconds: input.maxDurationSeconds,
      name: input.name,
      requiresignedurls: input.requireSignedURLs === true,
      scheduleddeletion: input.scheduledDeletion ?? undefined,
      thumbnailtimestamppct: input.thumbnailTimestampPct,
      watermark: input.watermarkUID,
    })
    if (metadata) {
      headers['Upload-Metadata'] = metadata
    }
    if (input.creator) {
      headers['Upload-Creator'] = input.creator
    }
    const response = await this.request('', {
      headers,
      method: 'POST',
      query: { direct_user: true },
      raw: true,
    })
    const location = response.headers.get('location')
    const uid = response.headers.get('stream-media-id')
    await response.body?.cancel().catch(() => undefined)
    if (!location || !uid) {
      throw new CloudflareStreamError(
        'Cloudflare Stream did not return Location / stream-media-id headers for the tus upload',
        response.status,
      )
    }
    return { location, uid }
  }

  /** Asks Cloudflare to fetch a video from a public URL. */
  uploadFromUrl({ input, url, ...rest }: CopyFromUrlRequest): Promise<StreamVideo> {
    return this.request<StreamVideo>('/copy', { json: { ...rest, input: input ?? url }, method: 'POST' })
  }

  /**
   * Uploads a file from the server. Every setting is part of the upload's creation, so the video never
   * exists without them (e.g. briefly public before `requireSignedURLs` is set):
   * - files ≤200MB: a one-time direct upload (`POST /direct_upload`), then the file as a multipart POST to its URL;
   * - bigger files: tus, with the settings in `Upload-Metadata`. Custom `meta` keys besides `name` can't go
   *   there, so they're set right after the tus upload is created, before any bytes are sent.
   *
   * Without `maxDurationSeconds`, Cloudflare's maximum ({@link UPLOAD_MAX_DURATION_SECONDS}) is reserved
   * until the file arrives.
   */
  async uploadFile(file: Blob | Uint8Array, options: UploadFileOptions = {}): Promise<StreamVideo> {
    const blob = file instanceof Blob ? file : new Blob([file as Uint8Array<ArrayBuffer>])
    const name = options.filename ?? (options.meta?.name as string | undefined) ?? 'upload'
    const meta: Record<string, unknown> = { ...options.meta, name: options.meta?.name ?? name }
    const maxDurationSeconds = options.maxDurationSeconds ?? UPLOAD_MAX_DURATION_SECONDS

    if (blob.size > BASIC_UPLOAD_MAX_BYTES) {
      const { location, uid } = await this.createTusUpload({
        allowedOrigins: options.allowedOrigins,
        creator: options.creator,
        expiry: options.expiry,
        maxDurationSeconds,
        name: String(meta.name),
        requireSignedURLs: options.requireSignedURLs,
        scheduledDeletion: options.scheduledDeletion,
        thumbnailTimestampPct: options.thumbnailTimestampPct,
        uploadLength: blob.size,
        watermarkUID: options.watermark?.uid,
      })
      if (hasCustomMeta(meta)) {
        await this.updateVideo(uid, { meta }).catch(async (err: unknown) => {
          await this.deleteVideo(uid).catch(() => undefined)
          throw err
        })
      }
      await this.tusPatchAll(location, blob, options.chunkSize)
      return this.getVideo(uid)
    }

    const direct = await this.createDirectUpload({
      maxDurationSeconds,
      meta,
      ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(options.creator ? { creator: options.creator } : {}),
      ...(options.expiry ? { expiry: options.expiry } : {}),
      ...(options.requireSignedURLs !== undefined ? { requireSignedURLs: options.requireSignedURLs } : {}),
      ...(options.scheduledDeletion !== undefined ? { scheduledDeletion: options.scheduledDeletion } : {}),
      ...(options.thumbnailTimestampPct !== undefined ? { thumbnailTimestampPct: options.thumbnailTimestampPct } : {}),
      ...(options.watermark ? { watermark: options.watermark } : {}),
    })
    const form = new FormData()
    // Cloudflare replaces `meta.name` with the uploaded file's name, so the part is named after the video.
    form.append('file', blob, String(meta.name))
    let response: Response
    try {
      // The one-time URL needs no credentials. Not retried: it's a POST of the whole file.
      response = await this.fetchImpl(direct.uploadURL, { body: form, method: 'POST' })
    } catch (err) {
      await this.deleteVideo(direct.uid).catch(() => undefined)
      const cause = err as Error & { cause?: { code?: string; message?: string } }
      const detail = cause.cause?.code ?? cause.cause?.message ?? cause.message
      throw new CloudflareStreamError(`Could not upload the file to Cloudflare Stream: ${detail}`, 0)
    }
    if (!response.ok) {
      const error = await this.toError(response)
      // Don't leave the pending video (and its storage reservation) behind.
      await this.deleteVideo(direct.uid).catch(() => undefined)
      throw error
    }
    await response.body?.cancel().catch(() => undefined)
    return this.getVideo(direct.uid)
  }

  /** Uploads a blob to a tus endpoint in Cloudflare-compatible chunks. */
  async tusPatchAll(location: string, blob: Blob, chunkSize?: number): Promise<void> {
    const size = normalizeTusChunkSize(chunkSize)
    let offset = 0
    while (offset < blob.size) {
      const chunk = blob.slice(offset, Math.min(offset + size, blob.size))
      const response = await this.fetchImpl(location, {
        body: chunk,
        headers: {
          'Content-Type': 'application/offset+octet-stream',
          'Tus-Resumable': '1.0.0',
          'Upload-Offset': String(offset),
        },
        method: 'PATCH',
      })
      if (!response.ok) {
        throw await this.toError(response)
      }
      const next = Number(response.headers.get('upload-offset'))
      await response.body?.cancel().catch(() => undefined)
      offset = Number.isFinite(next) && next > offset ? next : offset + chunk.size
    }
  }

  // ---------------------------------------------------------------------------
  // Videos
  // ---------------------------------------------------------------------------

  getVideo(uid: string): Promise<StreamVideo> {
    return this.request<StreamVideo>(`/${encodeURIComponent(uid)}`)
  }

  listVideos(query: ListVideosQuery = {}): Promise<StreamVideo[]> {
    return this.request<StreamVideo[]>('', {
      query: {
        after: query.after,
        asc: query.asc,
        before: query.before,
        creator: query.creator,
        limit: query.limit,
        search: query.search,
        status: query.status,
      },
    })
  }

  updateVideo(uid: string, settings: StreamVideoSettings): Promise<StreamVideo> {
    return this.request<StreamVideo>(`/${encodeURIComponent(uid)}`, { json: settings, method: 'POST' })
  }

  /** Deletes a video. Resolves `false` if the video did not exist. */
  async deleteVideo(uid: string): Promise<boolean> {
    try {
      await this.request(`/${encodeURIComponent(uid)}`, { method: 'DELETE' })
      return true
    } catch (err) {
      if (err instanceof CloudflareStreamError && err.isNotFound) {
        return false
      }
      throw err
    }
  }

  storageUsage(creator?: string): Promise<StreamStorageUsage> {
    return this.request<StreamStorageUsage>('/storage-usage', { query: { creator } })
  }

  // ---------------------------------------------------------------------------
  // Signed URLs
  // ---------------------------------------------------------------------------

  /** Asks Cloudflare to mint a signed token (rate-limited – prefer self-signing at scale). */
  async createToken(uid: string, body: CreateTokenRequest = {}): Promise<string> {
    const result = await this.request<{ token: string }>(`/${encodeURIComponent(uid)}/token`, {
      json: body,
      method: 'POST',
    })
    return result.token
  }

  createSigningKey(): Promise<StreamSigningKey> {
    return this.request<StreamSigningKey>('/keys', { method: 'POST' })
  }

  listSigningKeys(): Promise<StreamSigningKey[]> {
    return this.request<StreamSigningKey[]>('/keys')
  }

  async deleteSigningKey(id: string): Promise<void> {
    await this.request(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  // ---------------------------------------------------------------------------
  // Watermark profiles
  // ---------------------------------------------------------------------------

  /** Creates a watermark profile from an image URL Cloudflare downloads (PNG, up to 2 MiB). */
  createWatermark(url: string, settings: StreamWatermarkSettings = {}): Promise<StreamWatermark> {
    return this.request<StreamWatermark>('/watermarks', { json: { ...settings, url }, method: 'POST' })
  }

  getWatermark(uid: string): Promise<StreamWatermark> {
    return this.request<StreamWatermark>(`/watermarks/${encodeURIComponent(uid)}`)
  }

  /** Deletes a watermark profile. Resolves `false` if it did not exist. Videos keep their watermark. */
  async deleteWatermark(uid: string): Promise<boolean> {
    try {
      await this.request(`/watermarks/${encodeURIComponent(uid)}`, { method: 'DELETE' })
      return true
    } catch (err) {
      if (err instanceof CloudflareStreamError && err.isNotFound) {
        return false
      }
      throw err
    }
  }

  // ---------------------------------------------------------------------------
  // Captions
  // ---------------------------------------------------------------------------

  listCaptions(uid: string): Promise<StreamCaption[]> {
    return this.request<StreamCaption[]>(`/${encodeURIComponent(uid)}/captions`)
  }

  uploadCaption(uid: string, language: string, vtt: Blob | string, filename = `${language}.vtt`): Promise<StreamCaption> {
    const form = new FormData()
    const blob = typeof vtt === 'string' ? new Blob([vtt], { type: 'text/vtt' }) : vtt
    form.append('file', blob, filename)
    return this.request<StreamCaption>(`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}`, {
      body: form,
      method: 'PUT',
    })
  }

  generateCaption(uid: string, language: string): Promise<StreamCaption> {
    return this.request<StreamCaption>(
      `/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}/generate`,
      { method: 'POST' },
    )
  }

  getCaptionVtt(uid: string, language: string): Promise<string> {
    return this.request<string>(`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}/vtt`)
  }

  async deleteCaption(uid: string, language: string): Promise<void> {
    await this.request(`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}`, {
      method: 'DELETE',
    })
  }

  // ---------------------------------------------------------------------------
  // Additional audio tracks
  // ---------------------------------------------------------------------------

  async listAudioTracks(uid: string): Promise<StreamAudioTrack[]> {
    return (await this.request<{ audio?: StreamAudioTrack[] }>(`/${encodeURIComponent(uid)}/audio`))?.audio ?? []
  }

  /** Adds a track Cloudflare downloads from `url` (the origin must answer HEAD and range requests). */
  copyAudioTrack(uid: string, body: { label: string; url: string }): Promise<StreamAudioTrack> {
    return this.request<StreamAudioTrack>(`/${encodeURIComponent(uid)}/audio/copy`, { json: body, method: 'POST' })
  }

  /** Renames a track or makes it the default (which unsets the others). */
  updateAudioTrack(uid: string, audioUid: string, body: { default?: boolean; label?: string }): Promise<StreamAudioTrack> {
    return this.request<StreamAudioTrack>(`/${encodeURIComponent(uid)}/audio/${encodeURIComponent(audioUid)}`, { json: body, method: 'PATCH' })
  }

  /** Cloudflare refuses to delete the default track. */
  async deleteAudioTrack(uid: string, audioUid: string): Promise<void> {
    await this.request(`/${encodeURIComponent(uid)}/audio/${encodeURIComponent(audioUid)}`, { method: 'DELETE' })
  }

  // ---------------------------------------------------------------------------
  // Downloads
  // ---------------------------------------------------------------------------

  getDownloads(uid: string): Promise<StreamDownloads> {
    return this.request<StreamDownloads>(`/${encodeURIComponent(uid)}/downloads`)
  }

  createDownload(uid: string, type: StreamDownloadType = 'default'): Promise<StreamDownloads> {
    return this.request<StreamDownloads>(
      `/${encodeURIComponent(uid)}/downloads${type === 'audio' ? '/audio' : ''}`,
      { method: 'POST' },
    )
  }

  async deleteDownload(uid: string, type: StreamDownloadType = 'default'): Promise<void> {
    await this.request(`/${encodeURIComponent(uid)}/downloads/${type}`, { method: 'DELETE' })
  }

  // ---------------------------------------------------------------------------
  // Webhooks
  // ---------------------------------------------------------------------------

  setWebhook(notificationUrl: string): Promise<StreamWebhook> {
    return this.request<StreamWebhook>('/webhook', { json: { notificationUrl }, method: 'PUT' })
  }

  async getWebhook(): Promise<null | StreamWebhook> {
    try {
      return await this.request<StreamWebhook>('/webhook')
    } catch (err) {
      if (err instanceof CloudflareStreamError && err.isNotFound) {
        return null
      }
      throw err
    }
  }

  async deleteWebhook(): Promise<void> {
    await this.request('/webhook', { method: 'DELETE' })
  }
}
