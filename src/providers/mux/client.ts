import type {
  MuxAsset,
  MuxCreateAssetRequest,
  MuxCreateTrackRequest,
  MuxCreateUploadRequest,
  MuxListAssetsQuery,
  MuxListAssetsResponse,
  MuxPlaybackId,
  MuxPlaybackPolicy,
  MuxSigningKey,
  MuxStaticRendition,
  MuxStaticRenditionResolution,
  MuxTrack,
  MuxUpdateAssetRequest,
  MuxUpload,
} from './types.js'

import { ProviderError } from '../../core/errors.js'

export const DEFAULT_MUX_API_BASE_URL = 'https://api.mux.com'

/** Mux's resumable uploads take chunks in multiples of 256 KiB (all but the last). */
export const MUX_CHUNK_MULTIPLE = 256 * 1024

export type MuxClientOptions = {
  /** Override the API base URL (tests, proxies). Default `https://api.mux.com`. */
  apiBaseUrl?: string
  /** Custom fetch implementation. Defaults to global fetch. */
  fetch?: typeof fetch
  /** How many times to retry 429 / 5xx responses (and network errors on idempotent requests). Default 3. */
  maxRetries?: number
  /** Base delay for exponential backoff in ms. Default 500. */
  retryBaseDelayMs?: number
  /** Access token id (HTTP Basic user name). */
  tokenId: string
  /** Access token secret (HTTP Basic password). */
  tokenSecret: string
}

/** An error response from the Mux API. */
export class MuxError extends ProviderError {
  /** Mux's `error.messages`. */
  readonly messages: string[]
  /** Mux's `error.type`, e.g. `not_found` or `invalid_parameters`. */
  readonly type?: string

  constructor(message: string, status: number, error: { messages?: string[]; type?: string } = {}) {
    super(message, { details: error.type || error.messages?.length ? [error] : [], provider: 'mux', status })
    this.name = 'MuxError'
    this.messages = error.messages ?? []
    this.type = error.type
  }

  override get isNotFound(): boolean {
    return this.status === 404 || this.type === 'not_found'
  }
}

type RequestOptions = {
  json?: unknown
  method?: string
  query?: Record<string, number | string | undefined>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const enc = encodeURIComponent

/**
 * Minimal, dependency-free client for the Mux Video REST API (HTTP Basic auth, `{ data }` envelopes).
 * Retries 429 and 5xx responses with exponential backoff, honouring `Retry-After`.
 * @see https://www.mux.com/docs/api-reference
 */
export class MuxClient {
  readonly apiBaseUrl: string
  private readonly authorization: string
  private readonly fetchImpl: typeof fetch
  private readonly maxRetries: number
  private readonly retryBaseDelayMs: number

  constructor(options: MuxClientOptions) {
    if (!options.tokenId) {
      throw new Error('MuxClient: tokenId is required')
    }
    if (!options.tokenSecret) {
      throw new Error('MuxClient: tokenSecret is required')
    }
    this.authorization = `Basic ${Buffer.from(`${options.tokenId}:${options.tokenSecret}`).toString('base64')}`
    this.apiBaseUrl = (options.apiBaseUrl || DEFAULT_MUX_API_BASE_URL).replace(/\/+$/, '')
    this.fetchImpl = options.fetch ?? ((...args) => globalThis.fetch(...args))
    this.maxRetries = options.maxRetries ?? 3
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
  }

  // ---------------------------------------------------------------------------
  // Low-level
  // ---------------------------------------------------------------------------

  /** Sends a request and unwraps Mux's `{ data }` envelope. Resolves `undefined` for empty bodies (204). */
  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await this.requestRaw<{ data: T }>(path, options))?.data as T
  }

  /** Like `request`, without unwrapping (for responses with fields next to `data`, e.g. `next_cursor`). */
  async requestRaw<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = new URL(`${this.apiBaseUrl}${path}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value))
      }
    }
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: this.authorization }
    let body: string | undefined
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
        throw new MuxError(`Could not reach the Mux API (${method} ${url.pathname}): ${detail}`, 0)
      }
      // 429: Mux rate limits (POST ~1/s, others ~5/s). Safe to retry any method: the request was refused.
      const retryable = response.status === 429 || (response.status >= 500 && (idempotent || response.status === 503))
      if (retryable && attempt < this.maxRetries) {
        attempt++
        const retryAfter = Number(response.headers.get('retry-after'))
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 30_000) : this.retryBaseDelayMs * 2 ** (attempt - 1)
        await response.body?.cancel().catch(() => undefined)
        await sleep(delay)
        continue
      }
      const text = await response.text()
      if (!response.ok) {
        let error: { messages?: string[]; type?: string } = {}
        try {
          error = (JSON.parse(text) as { error?: typeof error }).error ?? {}
        } catch {
          // non-JSON error body
        }
        const detail = error.messages?.length ? error.messages.join('; ') : text.slice(0, 200)
        throw new MuxError(`Mux API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`, response.status, error)
      }
      if (!text) {
        return undefined as T
      }
      return JSON.parse(text) as T
    }
  }

  // ---------------------------------------------------------------------------
  // Direct uploads
  // ---------------------------------------------------------------------------

  createUpload(body: MuxCreateUploadRequest): Promise<MuxUpload> {
    return this.request<MuxUpload>('/video/v1/uploads', { json: body, method: 'POST' })
  }

  getUpload(uploadId: string): Promise<MuxUpload> {
    return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}`)
  }

  cancelUpload(uploadId: string): Promise<MuxUpload> {
    return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}/cancel`, { method: 'PUT' })
  }

  /**
   * Sends a file to a direct-upload URL: one `PUT` when it fits in `chunkSize`, otherwise resumable
   * `PUT`s with `Content-Range` headers (308 = continue). No Mux credentials are sent: the URL is signed.
   */
  async putFile(url: string, file: Blob, chunkSize = 0): Promise<void> {
    const total = file.size
    if (!chunkSize || total <= chunkSize) {
      const res = await this.fetchImpl(url, { body: file, method: 'PUT' })
      await res.body?.cancel().catch(() => undefined)
      if (!res.ok) {
        throw new MuxError(`Mux upload failed (HTTP ${res.status})`, res.status)
      }
      return
    }
    let offset = 0
    while (offset < total) {
      const end = Math.min(offset + chunkSize, total)
      const res = await this.fetchImpl(url, {
        body: file.slice(offset, end),
        headers: { 'Content-Range': `bytes ${offset}-${end - 1}/${total}` },
        method: 'PUT',
      })
      await res.body?.cancel().catch(() => undefined)
      if (res.status !== 308 && !res.ok) {
        throw new MuxError(`Mux upload failed (HTTP ${res.status})`, res.status)
      }
      const range = /bytes=\d+-(\d+)/.exec(res.headers.get('range') ?? '')
      offset = range ? Number(range[1]) + 1 : end
    }
  }

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  createAsset(body: MuxCreateAssetRequest): Promise<MuxAsset> {
    return this.request<MuxAsset>('/video/v1/assets', { json: body, method: 'POST' })
  }

  getAsset(assetId: string): Promise<MuxAsset> {
    return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`)
  }

  listAssets(query: MuxListAssetsQuery = {}): Promise<MuxListAssetsResponse> {
    return this.requestRaw<MuxListAssetsResponse>('/video/v1/assets', { query })
  }

  updateAsset(assetId: string, body: MuxUpdateAssetRequest): Promise<MuxAsset> {
    return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`, { json: body, method: 'PATCH' })
  }

  /** Deletes an asset. Resolves `false` if it did not exist. */
  async deleteAsset(assetId: string): Promise<boolean> {
    try {
      await this.request(`/video/v1/assets/${enc(assetId)}`, { method: 'DELETE' })
      return true
    } catch (err) {
      if (err instanceof MuxError && err.isNotFound) {
        return false
      }
      throw err
    }
  }

  // ---------------------------------------------------------------------------
  // Playback ids
  // ---------------------------------------------------------------------------

  createPlaybackId(assetId: string, policy: MuxPlaybackPolicy): Promise<MuxPlaybackId> {
    return this.request<MuxPlaybackId>(`/video/v1/assets/${enc(assetId)}/playback-ids`, { json: { policy }, method: 'POST' })
  }

  async deletePlaybackId(assetId: string, playbackId: string): Promise<void> {
    await this.request(`/video/v1/assets/${enc(assetId)}/playback-ids/${enc(playbackId)}`, { method: 'DELETE' })
  }

  // ---------------------------------------------------------------------------
  // Tracks (captions)
  // ---------------------------------------------------------------------------

  createTrack(assetId: string, body: MuxCreateTrackRequest): Promise<MuxTrack> {
    return this.request<MuxTrack>(`/video/v1/assets/${enc(assetId)}/tracks`, { json: body, method: 'POST' })
  }

  async deleteTrack(assetId: string, trackId: string): Promise<void> {
    await this.request(`/video/v1/assets/${enc(assetId)}/tracks/${enc(trackId)}`, { method: 'DELETE' })
  }

  /** Starts automatic captions from an audio track. Resolves the new text tracks. */
  generateSubtitles(assetId: string, audioTrackId: string, subtitles: { language_code: string; name?: string }[]): Promise<MuxTrack[]> {
    return this.request<MuxTrack[]>(`/video/v1/assets/${enc(assetId)}/tracks/${enc(audioTrackId)}/generate-subtitles`, {
      json: { generated_subtitles: subtitles },
      method: 'POST',
    })
  }

  // ---------------------------------------------------------------------------
  // Static renditions (downloads)
  // ---------------------------------------------------------------------------

  createStaticRendition(assetId: string, resolution: MuxStaticRenditionResolution): Promise<MuxStaticRendition> {
    return this.request<MuxStaticRendition>(`/video/v1/assets/${enc(assetId)}/static-renditions`, {
      json: { resolution },
      method: 'POST',
    })
  }

  async deleteStaticRendition(assetId: string, renditionId: string): Promise<void> {
    await this.request(`/video/v1/assets/${enc(assetId)}/static-renditions/${enc(renditionId)}`, { method: 'DELETE' })
  }

  // ---------------------------------------------------------------------------
  // Signing keys (need an access token with System write permission)
  // ---------------------------------------------------------------------------

  createSigningKey(): Promise<MuxSigningKey> {
    return this.request<MuxSigningKey>('/system/v1/signing-keys', { method: 'POST' })
  }

  listSigningKeys(): Promise<MuxSigningKey[]> {
    return this.request<MuxSigningKey[]>('/system/v1/signing-keys')
  }

  async deleteSigningKey(id: string): Promise<void> {
    await this.request(`/system/v1/signing-keys/${enc(id)}`, { method: 'DELETE' })
  }
}
