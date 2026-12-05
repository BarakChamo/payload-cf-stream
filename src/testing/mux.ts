import { generateKeyPairSync, randomBytes, randomUUID, verify, type KeyObject } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import nodePath from 'node:path'

import type { VideoStatus } from '../core/status.js'
import type { MuxVideoOptions } from '../providers/mux/options.js'
import type {
  MuxAsset,
  MuxInput,
  MuxMp4Support,
  MuxNewAssetSettings,
  MuxPlaybackId,
  MuxPlaybackPolicy,
  MuxStaticRendition,
  MuxStaticRenditionResolution,
  MuxTrack,
  MuxUpload,
  MuxWebhookEvent,
} from '../providers/mux/types.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog, FakeServerOptions } from './types.js'

import { MUX_CHUNK_MULTIPLE } from '../providers/mux/client.js'
import { MUX_AUDIENCES, type MuxAudience } from '../providers/mux/signing.js'
import { createMuxSignatureHeader, MUX_SIGNATURE_HEADER } from '../providers/mux/webhook.js'

export type FakeMuxOptions = {
  /** Enforce Mux's 256 KiB chunk multiple on resumable uploads. Default true. */
  enforceChunkMultiple?: boolean
  tokenId?: string
  tokenSecret?: string
} & FakeServerOptions

/** The options `muxVideo()` needs to talk to a fake running at `url`. */
export type FakeMuxProviderOptions = Pick<MuxVideoOptions, 'apiBaseUrl' | 'delivery' | 'signingKey' | 'tokenId' | 'tokenSecret' | 'webhook'>

type FakeUpload = MuxUpload & { received: number }

/** Where a text or audio track's file came from (`POST …/tracks` `url`), for assertions. */
export type FakeMuxTrackSource = { assetId: string; label?: string; language: string; trackId: string; type?: 'audio' | 'text'; url: string }

const NEUTRAL_TO_MUX: Record<VideoStatus, MuxAsset['status']> = {
  error: 'errored',
  processing: 'preparing',
  queued: 'preparing',
  ready: 'ready',
  waiting: 'preparing',
}

const CORS = {
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'Range',
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const muxError = (type: string, ...messages: string[]) => ({ error: { messages, type } })

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

/** Mux-style ids: long, URL-safe, alphanumeric. */
const newId = () => randomBytes(18).toString('base64url').replace(/[-_]/g, 'x')

const placeholderSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#433"/><polygon points="65,30 65,60 95,45" fill="#fff"/></svg>'

const HOUR_SECONDS = 3600

/**
 * The fake's Mux Data audience, per asset: one view starting every hour, alternating between countries
 * (US, US, GB), each playing for 30 seconds, and one unique viewer per UTC day with views. Library
 * metrics add up every asset the fake holds; an unknown asset has no views (as at Mux).
 */
export const FAKE_MUX_DATA = {
  countries: ['US', 'US', 'GB'],
  playingTimeMsPerView: 30_000,
  viewsPerHour: 1,
} as const

/** Mux's ISO bucket start: no milliseconds. */
const muxIso = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')

const RENDITION_FILES: Partial<Record<MuxStaticRenditionResolution, NonNullable<MuxStaticRendition['name']>>> = {
  'audio-only': 'audio.m4a',
  highest: 'highest.mp4',
}

/**
 * An in-memory fake of the Mux Video API, its direct-upload URLs (single or chunked `PUT` with
 * `Content-Range`) and delivery (`stream.mux.com`, `image.mux.com`, `player.mux.com`, with signed
 * tokens checked per audience) for local development and tests: no Mux account needed.
 *
 * ```ts
 * const fake = await startFakeMux()
 * videoPlugin({ providers: [muxVideo(fake.providerOptions)] })
 * ```
 *
 * Text and audio tracks are not fetched from their `url` (the fake usually can't reach your server); the
 * URL is recorded in `trackSources` and the track becomes ready after the processing delay.
 */
export class FakeMux implements FakeProviderServer<FakeMuxProviderOptions> {
  /** The options `muxVideo()` needs to talk to a fake running at `url` (e.g. in another process). */
  static optionsForUrl(url: string, tokenId = 'fake-token-id', tokenSecret = 'fake-token-secret'): FakeMuxProviderOptions {
    const base = url.replace(/\/+$/, '')
    return { apiBaseUrl: base, delivery: { image: `${base}/image`, player: `${base}/player`, stream: `${base}/stream` }, tokenId, tokenSecret }
  }

  /**
   * Asks a fake running at `url` (e.g. in another process) for a signing key, as `POST
   * /system/v1/signing-keys` does at Mux, and returns it as provider options.
   */
  static async signingOptionsForUrl(url: string, tokenId = 'fake-token-id', tokenSecret = 'fake-token-secret'): Promise<Pick<FakeMuxProviderOptions, 'signingKey'>> {
    const res = await fetch(`${url.replace(/\/+$/, '')}/system/v1/signing-keys`, {
      headers: { authorization: `Basic ${Buffer.from(`${tokenId}:${tokenSecret}`).toString('base64')}` },
      method: 'POST',
    })
    if (!res.ok) {
      throw new Error(`FakeMux: could not create a signing key (HTTP ${res.status})`)
    }
    const { data } = (await res.json()) as { data: { id: string; private_key: string } }
    return { signingKey: { keyId: data.id, privateKey: data.private_key } }
  }

  readonly assets = new Map<string, MuxAsset>()
  /** The overlay (watermark) inputs each asset was created with. Mux doesn't return them on the asset. */
  readonly overlays = new Map<string, MuxInput[]>()
  readonly provider = 'mux'
  /** Every request received (for assertions). */
  readonly requests: FakeRequestLog[] = []
  readonly tokenId: string
  readonly tokenSecret: string
  /** Sources of the text tracks created through the API. */
  readonly trackSources: FakeMuxTrackSource[] = []
  /** Sources of the alternate audio tracks (the audio entries of `trackSources`). */
  get audioSources(): FakeMuxTrackSource[] {
    return this.trackSources.filter((s) => s.type === 'audio')
  }
  readonly uploads = new Map<string, FakeUpload>()
  /** Where the fake sends webhooks, if anywhere (see `setWebhook`). */
  webhook: { secret: string; url: string } | null = null
  private baseUrl = ''
  private readonly keys = new Map<string, KeyObject>()
  private readonly options: { autoProcess: boolean; enforceChunkMultiple: boolean; hlsFixtureDir?: string; port: number; processingDelayMs: number; publicUrl?: string }
  private server: null | Server = null
  private readonly timers = new Set<NodeJS.Timeout>()
  private dataAccess = true
  private uploadFailures: ('disconnect' | number)[] = []

  constructor(options: FakeMuxOptions = {}) {
    this.tokenId = options.tokenId ?? 'fake-token-id'
    this.tokenSecret = options.tokenSecret ?? 'fake-token-secret'
    this.options = {
      autoProcess: options.autoProcess ?? true,
      enforceChunkMultiple: options.enforceChunkMultiple ?? true,
      hlsFixtureDir: options.hlsFixtureDir,
      port: options.port ?? 0,
      processingDelayMs: options.processingDelayMs ?? 300,
      publicUrl: options.publicUrl?.replace(/\/+$/, '') || undefined,
    }
  }

  get url(): string {
    return this.baseUrl
  }

  get providerOptions(): FakeMuxProviderOptions {
    return FakeMux.optionsForUrl(this.baseUrl, this.tokenId, this.tokenSecret)
  }

  localSigningOptions(): Partial<FakeMuxProviderOptions> {
    return { signingKey: this.createSigningKey() }
  }

  webhookOptions(secret: string): Partial<FakeMuxProviderOptions> {
    return { webhook: { secret } }
  }

  /** Sends signed webhooks for upload and asset events to `url` from now on (`null` stops). */
  setWebhook(url: null | string, secret = 'fake-webhook-secret'): void {
    this.webhook = url ? { secret, url } : null
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.route(req, res).catch((err: unknown) => json(res, 500, muxError('internal_error', (err as Error).message)))
    })
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(this.options.port, '127.0.0.1', () => {
        this.server!.off('error', reject)
        resolve()
      })
    }).catch((err: unknown) => {
      this.server = null
      throw err
    })
    const { port } = this.server.address() as AddressInfo
    this.baseUrl = this.options.publicUrl ?? `http://127.0.0.1:${port}`
    return this
  }

  async stop(): Promise<void> {
    for (const t of this.timers) {
      clearTimeout(t)
    }
    this.timers.clear()
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()))
      this.server.closeAllConnections?.()
      this.server = null
    }
  }

  reset(): void {
    this.assets.clear()
    this.overlays.clear()
    this.uploads.clear()
    this.requests.length = 0
    this.trackSources.length = 0
    this.webhook = null
    this.keys.clear()
    this.uploadFailures = []
    this.dataAccess = true
  }

  // ---------------------------------------------------------------------------
  // Test helpers
  // ---------------------------------------------------------------------------

  /** Registers a new signing key and returns it as Mux does (base64 PEM). */
  createSigningKey(): { keyId: string; privateKey: string } {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const keyId = newId()
    this.keys.set(keyId, publicKey)
    const pem = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
    return { keyId, privateKey: Buffer.from(pem).toString('base64') }
  }

  addAsset(input: FakeAssetInput = {}): { assetId: string; playbackId: string } {
    const asset = this.newAsset({
      meta: { ...(input.title ? { title: input.title } : {}), ...(input.creator ? { creator_id: input.creator } : {}) },
      playback_policies: [input.signedPlayback ? 'signed' : 'public'],
    })
    if (input.createdAt) {
      asset.created_at = String(Math.floor(Date.parse(input.createdAt) / 1000))
    }
    this.setStatus(asset.id, input.status ?? 'ready')
    return { assetId: asset.id, playbackId: asset.playback_ids![0]!.id }
  }

  assetIds(): string[] {
    return [...this.assets.keys()]
  }

  /** True when an asset has this id, or a direct upload that is still waiting for its file. */
  hasAsset(id: string): boolean {
    return this.assets.has(id) || this.uploads.get(id)?.status === 'waiting'
  }

  /** Removes an asset (or a direct upload) as if it vanished at Mux. */
  removeAsset(id: string): void {
    this.assets.delete(id)
    this.uploads.delete(id)
  }

  /** Completes a direct upload (as if the browser had sent the file) and resolves the new asset's id. */
  simulateUpload(ref: { assetId?: null | string; uploadId?: null | string }): { assetId: string } {
    if (ref.assetId) {
      this.mustGet(ref.assetId)
      return { assetId: ref.assetId }
    }
    const upload = this.uploads.get(ref.uploadId ?? '')
    if (!upload) {
      throw new Error(`FakeMux: unknown upload ${String(ref.uploadId)}`)
    }
    if (upload.status === 'waiting') {
      this.completeUpload(upload)
    }
    if (!upload.asset_id) {
      throw new Error(`FakeMux: upload ${upload.id} is ${upload.status}`)
    }
    return { assetId: upload.asset_id }
  }

  /** Marks an upload as cancelled, timed out or errored (it then never becomes an asset). */
  failUpload(uploadId: string, status: 'cancelled' | 'errored' | 'timed_out' = 'timed_out'): void {
    const upload = this.uploads.get(uploadId)
    if (!upload) {
      throw new Error(`FakeMux: unknown upload ${uploadId}`)
    }
    upload.status = status
    if (status === 'errored') {
      upload.error = { message: 'The file could not be read', type: 'invalid_input' }
    }
  }

  /**
   * Gives an asset MP4s through the deprecated `mp4_support`, as older integrations did: one aggregate
   * `static_renditions.status` and, once ready, files without `id` or `status` (as for a video with
   * sound). `none` removes them.
   */
  setMp4Support(assetId: string, mp4Support: MuxMp4Support, status: 'errored' | 'preparing' | 'ready' = 'ready'): void {
    const asset = this.mustGet(assetId)
    if (mp4Support === 'none') {
      asset.mp4_support = 'none'
      delete asset.static_renditions
      return
    }
    const names: NonNullable<MuxStaticRendition['name']>[] = {
      'audio-only': ['audio.m4a' as const],
      'audio-only,capped-1080p': ['audio.m4a' as const, 'capped-1080p.mp4' as const],
      'capped-1080p': ['capped-1080p.mp4' as const],
      standard: ['low.mp4' as const, 'medium.mp4' as const, 'high.mp4' as const],
    }[mp4Support]
    asset.mp4_support = mp4Support
    asset.static_renditions = {
      status,
      ...(status === 'ready'
        ? { files: names.map((name): MuxStaticRendition => ({ ext: name.endsWith('.m4a') ? 'm4a' : 'mp4', filesize: '1024', name })) }
        : {}),
    }
  }

  /**
   * Makes the next requests to direct-upload URLs fail, one per entry, in order: with an HTTP status,
   * or `'disconnect'` to drop the connection (a network error for the client). No entries: stop failing.
   */
  failUploadRequests(...failures: ('disconnect' | number)[]): void {
    this.uploadFailures = [...failures]
  }

  /**
   * `false`: the token has no Mux Data permission, so Data API requests (`/data/v1/…`) answer 403, as Mux
   * does for a token created without it.
   */
  setDataAccess(enabled: boolean): void {
    this.dataAccess = enabled
  }

  setStatus(assetId: string, status: VideoStatus, error?: { code: string; message: string }): void {
    const asset = this.mustGet(assetId)
    const state = NEUTRAL_TO_MUX[status]
    if (state === 'ready') {
      this.markReady(asset)
      return
    }
    asset.status = state
    delete asset.errors
    if (state === 'errored') {
      asset.errors = { messages: [error?.message ?? 'The video could not be processed'], type: error?.code ?? 'invalid_input' }
      asset.progress = { progress: -1, state: 'errored' }
    } else {
      asset.progress = status === 'processing' ? { progress: 50, state: 'transcoding' } : { progress: 0, state: 'ingesting' }
    }
  }

  /** A signed webhook for an asset's current state, as Mux would send it. */
  buildWebhook(assetId: string, secret = this.webhook?.secret ?? 'fake-webhook-secret'): { body: string; headers: Record<string, string> } {
    const asset = this.mustGet(assetId)
    const type = asset.status === 'ready' ? 'video.asset.ready' : asset.status === 'errored' ? 'video.asset.errored' : 'video.asset.updated'
    return this.signedEvent(this.event(type, 'asset', asset.id, asset), secret)
  }

  /** A signed `video.upload.*` webhook for an upload's current state. */
  buildUploadWebhook(uploadId: string, secret = this.webhook?.secret ?? 'fake-webhook-secret'): { body: string; headers: Record<string, string> } {
    const upload = this.uploads.get(uploadId)
    if (!upload) {
      throw new Error(`FakeMux: unknown upload ${uploadId}`)
    }
    const type = upload.status === 'asset_created' ? 'video.upload.asset_created' : upload.status === 'cancelled' ? 'video.upload.cancelled' : upload.status === 'errored' ? 'video.upload.errored' : 'video.upload.created'
    return this.signedEvent(this.event(type, 'upload', upload.id, this.publicUpload(upload)), secret)
  }

  /** Signs any event body (e.g. a duplicate or a tampered one). */
  signedEvent(event: MuxWebhookEvent, secret: string, timestamp?: number): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify(event)
    return { body, headers: { 'content-type': 'application/json', [MUX_SIGNATURE_HEADER]: createMuxSignatureHeader(secret, body, timestamp) } }
  }

  event(type: string, objectType: string, objectId: string, data: object): MuxWebhookEvent {
    return {
      attempts: [],
      created_at: new Date().toISOString(),
      data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
      environment: { id: 'fake-env', name: 'Fake' },
      id: randomUUID(),
      object: { id: objectId, type: objectType },
      type,
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private mustGet(assetId: string): MuxAsset {
    const asset = this.assets.get(assetId)
    if (!asset) {
      throw new Error(`FakeMux: unknown asset ${assetId}`)
    }
    return asset
  }

  private newAsset(settings: MuxNewAssetSettings, uploadId?: string): MuxAsset {
    const id = newId()
    const asset: MuxAsset = {
      created_at: String(Math.floor(Date.now() / 1000)),
      id,
      ...(settings.max_resolution_tier ? { max_resolution_tier: settings.max_resolution_tier } : {}),
      ...(settings.meta && Object.keys(settings.meta).length ? { meta: { ...settings.meta } } : {}),
      ...(settings.passthrough ? { passthrough: settings.passthrough } : {}),
      playback_ids: (settings.playback_policies ?? []).map((policy) => ({ id: newId(), policy })),
      progress: { progress: 0, state: 'ingesting' },
      status: 'preparing',
      ...(settings.test ? { test: true } : {}),
      tracks: [],
      ...(uploadId ? { upload_id: uploadId } : {}),
      video_quality: settings.video_quality ?? 'basic',
    }
    this.assets.set(id, asset)
    const overlays = (settings.inputs ?? []).filter((input) => input.overlay_settings)
    if (overlays.length) {
      this.overlays.set(id, overlays)
    }
    return asset
  }

  private markReady(asset: MuxAsset) {
    asset.status = 'ready'
    delete asset.errors
    asset.progress = { progress: 100, state: 'completed' }
    asset.duration = asset.duration && asset.duration > 0 ? asset.duration : 5
    asset.aspect_ratio = '16:9'
    asset.resolution_tier = '720p'
    asset.max_stored_resolution = 'HD'
    const others = (asset.tracks ?? []).filter((t) => t.type === 'text' || (t.type === 'audio' && !t.primary))
    asset.tracks = [
      { duration: asset.duration, id: `${asset.id}-video`, max_frame_rate: 30, max_height: 720, max_width: 1280, type: 'video' },
      { duration: asset.duration, id: `${asset.id}-audio`, language_code: 'en', primary: true, status: 'ready', type: 'audio' },
      ...others,
    ]
  }

  /** Mux's checks of overlay inputs: an image URL, valid alignments, percentages or pixels. */
  private invalidOverlay(inputs: unknown): null | string {
    const size = /^-?\d+(\.\d+)?(%|px)$/
    const valid: Record<string, (v: string) => boolean> = {
      height: (v) => size.test(v),
      horizontal_align: (v) => ['left', 'center', 'right'].includes(v),
      horizontal_margin: (v) => size.test(v),
      opacity: (v) => /^\d+(\.\d+)?%$/.test(v),
      vertical_align: (v) => ['top', 'middle', 'bottom'].includes(v),
      vertical_margin: (v) => size.test(v),
      width: (v) => size.test(v),
    }
    for (const { overlay_settings: overlay, url } of Array.isArray(inputs) ? (inputs as MuxInput[]) : []) {
      if (overlay && !/^https?:\/\//.test(url ?? '')) {
        return 'An overlay input needs an image url'
      }
      const bad = Object.entries(overlay ?? {}).find(([key, value]) => !valid[key]?.(String(value)))
      if (bad) {
        return `overlay_settings.${bad[0]} is invalid`
      }
    }
    return null
  }

  private schedule(fn: () => void, delay: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, delay)
    this.timers.add(timer)
  }

  /** Moves a new asset through processing to ready (when `autoProcess`), sending webhooks. */
  private ingest(asset: MuxAsset) {
    void this.sendWebhook(this.event('video.asset.created', 'asset', asset.id, asset))
    if (!this.options.autoProcess) {
      return
    }
    const delay = this.options.processingDelayMs
    this.schedule(() => {
      if (this.assets.get(asset.id) !== asset || asset.status !== 'preparing') {
        return
      }
      asset.progress = { progress: 50, state: 'transcoding' }
      this.schedule(() => {
        if (this.assets.get(asset.id) !== asset || asset.status !== 'preparing') {
          return
        }
        this.markReady(asset)
        void this.sendWebhook(this.event('video.asset.ready', 'asset', asset.id, asset))
      }, delay / 2)
    }, delay / 2)
  }

  private completeUpload(upload: FakeUpload) {
    const asset = this.newAsset(upload.new_asset_settings ?? {}, upload.id)
    upload.status = 'asset_created'
    upload.asset_id = asset.id
    void this.sendWebhook(this.event('video.upload.asset_created', 'upload', upload.id, this.publicUpload(upload)))
    this.ingest(asset)
  }

  private async sendWebhook(event: MuxWebhookEvent) {
    if (!this.webhook) {
      return
    }
    const { body, headers } = this.signedEvent(event, this.webhook.secret)
    await fetch(this.webhook.url, { body, headers, method: 'POST' }).catch(() => undefined)
  }

  private publicUpload(upload: FakeUpload): MuxUpload {
    const { received: _r, ...rest } = upload
    return rest
  }

  private findByPlaybackId(playbackId: string): { asset: MuxAsset; playback: MuxPlaybackId } | null {
    for (const asset of this.assets.values()) {
      const playback = asset.playback_ids?.find((p) => p.id === playbackId)
      if (playback) {
        return { asset, playback }
      }
    }
    return null
  }

  /** Verifies a delivery request: public ids need nothing, signed ids a valid token for `audience`. */
  private authorizeDelivery(playbackId: string, audience: MuxAudience, token: null | string): { asset: MuxAsset } | number {
    const found = this.findByPlaybackId(playbackId)
    if (!found) {
      return 404
    }
    if (found.playback.policy === 'public') {
      return { asset: found.asset }
    }
    if (!token) {
      return 403
    }
    const [h, p, s] = token.split('.')
    if (!h || !p || !s) {
      return 403
    }
    try {
      const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg?: string; kid?: string }
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as { aud?: string; exp?: number; kid?: string; sub?: string }
      const kid = header.kid ?? payload.kid
      const key = kid ? this.keys.get(kid) : undefined
      if (header.alg !== 'RS256' || !key || !verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) {
        return 403
      }
      if (!payload.exp || payload.exp < Date.now() / 1000 || payload.sub !== playbackId || payload.aud !== MUX_AUDIENCES[audience]) {
        return 403
      }
      return { asset: found.asset }
    } catch {
      return 403
    }
  }

  /** Points every URI in a playlist at `${playbackId}/…` and carries the token along. */
  private rewritePlaylist(text: string, prefix: string, token: null | string): string {
    const rewrite = (uri: string) => (/^[a-z]+:\/\//i.test(uri) ? uri : `${prefix}${uri}${token ? `?token=${encodeURIComponent(token)}` : ''}`)
    return text
      .split('\n')
      .map((line) =>
        line.startsWith('#') ? line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${rewrite(uri)}"`) : line.trim() ? rewrite(line.trim()) : line,
      )
      .join('\n')
  }

  private async serveFixture(res: ServerResponse, file: string, transform?: (text: string) => string): Promise<boolean> {
    if (!this.options.hlsFixtureDir || !/^[\w-]+\.(?:m3u8|m4s|mp4)$/.test(file)) {
      return false
    }
    try {
      const body = await readFile(nodePath.join(this.options.hlsFixtureDir, file))
      const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : file.endsWith('.m4s') ? 'video/iso.segment' : 'video/mp4'
      res.writeHead(200, { ...CORS, 'content-type': type })
      res.end(transform && file.endsWith('.m3u8') ? transform(body.toString('utf8')) : body)
    } catch {
      res.writeHead(404, CORS)
      res.end('Not Found')
    }
    return true
  }

  private deny(res: ServerResponse, status: number) {
    res.writeHead(status, { ...CORS, 'content-type': 'text/plain' })
    res.end(status === 403 ? 'Forbidden' : status === 412 ? 'Not ready' : 'Not Found')
  }

  private async routeDelivery(url: URL, res: ServerResponse): Promise<boolean> {
    const token = url.searchParams.get('token')
    // ---- stream.mux.com ----
    const master = /^\/stream\/([^/.]+)\.m3u8$/.exec(url.pathname)
    if (master) {
      const pid = decodeURIComponent(master[1]!)
      const auth = this.authorizeDelivery(pid, 'video', token)
      if (typeof auth === 'number') {
        this.deny(res, auth)
        return true
      }
      if (auth.asset.status !== 'ready') {
        this.deny(res, 412)
        return true
      }
      if (await this.serveFixture(res, 'video.m3u8', (text) => this.rewritePlaylist(text, `${encodeURIComponent(pid)}/`, token))) {
        return true
      }
      res.writeHead(200, { ...CORS, 'content-type': 'application/vnd.apple.mpegurl' })
      res.end('#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-ENDLIST\n')
      return true
    }
    const streamFile = /^\/stream\/([^/]+)\/(.+)$/.exec(url.pathname)
    if (streamFile) {
      const auth = this.authorizeDelivery(decodeURIComponent(streamFile[1]!), 'video', token)
      if (typeof auth === 'number') {
        this.deny(res, auth)
        return true
      }
      const file = streamFile[2]!
      const rendition = auth.asset.static_renditions?.files?.find((f) => f.name === file)
      if (file.endsWith('.mp4') || file.endsWith('.m4a')) {
        if (rendition) {
          // `mp4_support` files have no status of their own: the aggregate one applies.
          const ready = (rendition.status ?? auth.asset.static_renditions?.status) === 'ready'
          res.writeHead(ready ? 200 : 404, { ...CORS, 'content-type': file.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4' })
          res.end()
          return true
        }
      }
      if (await this.serveFixture(res, file, (text) => this.rewritePlaylist(text, '', token))) {
        return true
      }
      this.deny(res, 404)
      return true
    }
    // ---- image.mux.com ----
    const image = /^\/image\/([^/]+)\/(thumbnail|animated|storyboard)\.(\w+)$/.exec(url.pathname)
    if (image) {
      const audience: MuxAudience = image[2] === 'thumbnail' ? 'thumbnail' : image[2] === 'animated' ? 'gif' : 'storyboard'
      const auth = this.authorizeDelivery(decodeURIComponent(image[1]!), audience, token)
      if (typeof auth === 'number') {
        this.deny(res, auth)
        return true
      }
      if (image[2] === 'storyboard' && image[3] !== 'jpg') {
        // Like Mux: one tile per second of video, from a single sprite next to the track.
        const tokenParam = token ? `?token=${encodeURIComponent(token)}` : ''
        const sprite = `${url.origin}${url.pathname.replace(/storyboard\.\w+$/, 'storyboard.jpg')}${tokenParam}`
        const seconds = Math.max(1, Math.ceil(auth.asset.duration ?? 5))
        const cues = Array.from({ length: seconds }, (_, i) => {
          const time = (n: number) => `00:00:${String(Math.floor(n)).padStart(2, '0')}.000`
          return `${time(i)} --> ${time(i + 1)}\n${sprite}#xywh=${(i % 5) * 160},${Math.floor(i / 5) * 90},160,90`
        })
        res.writeHead(200, { ...CORS, 'content-type': image[3] === 'vtt' ? 'text/vtt' : 'application/json' })
        res.end(image[3] === 'vtt' ? `WEBVTT\n\n${cues.join('\n\n')}\n` : '{}')
        return true
      }
      res.writeHead(200, { ...CORS, 'content-type': 'image/svg+xml' })
      res.end(placeholderSvg)
      return true
    }
    // ---- player.mux.com ----
    const player = /^\/player\/(?:watch\/)?([^/]+)$/.exec(url.pathname)
    if (player) {
      const pid = decodeURIComponent(player[1]!)
      const auth = this.authorizeDelivery(pid, 'video', url.searchParams.get('playback-token'))
      if (typeof auth === 'number') {
        this.deny(res, auth)
        return true
      }
      const thumbToken = url.searchParams.get('thumbnail-token')
      if (thumbToken && typeof this.authorizeDelivery(pid, 'thumbnail', thumbToken) === 'number') {
        this.deny(res, 403)
        return true
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font:14px sans-serif;display:grid;place-items:center;height:100vh"><div data-testid="fake-player">Fake Mux player: ${pid}</div></body></html>`,
      )
      return true
    }
    return false
  }

  /** `PUT /upload/:id`: the one-time direct upload URL (single PUT, or chunks with Content-Range). */
  private async routeUpload(id: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const upload = this.uploads.get(id)
    if (!upload || upload.status !== 'waiting') {
      res.writeHead(upload ? 400 : 404, CORS)
      res.end(upload ? `Upload is ${upload.status}` : 'Not Found')
      return
    }
    const body = await readBody(req)
    const failure = this.uploadFailures.shift()
    if (failure === 'disconnect') {
      req.socket.destroy()
      return
    }
    if (failure !== undefined) {
      res.writeHead(failure, CORS)
      res.end('Simulated failure')
      return
    }
    const range = req.headers['content-range']
    if (!range) {
      upload.received = body.length
      this.completeUpload(upload)
      res.writeHead(200, CORS)
      res.end()
      return
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(range))
    if (!match) {
      res.writeHead(400, CORS)
      res.end('Invalid Content-Range')
      return
    }
    const [start, end, total] = [Number(match[1]), Number(match[2]), Number(match[3])]
    // A gap is an error; bytes received twice (a chunk resent after a pause) are ignored, as Google
    // Cloud Storage (behind Mux's upload URLs) does.
    if (start > upload.received || end < start || end >= total || end - start + 1 !== body.length) {
      res.writeHead(400, CORS)
      res.end('Content-Range does not match the bytes received so far')
      return
    }
    const last = end + 1 === total
    if (this.options.enforceChunkMultiple && !last && body.length % MUX_CHUNK_MULTIPLE !== 0) {
      res.writeHead(400, CORS)
      res.end('Chunks must be a multiple of 256 KiB')
      return
    }
    upload.received = Math.max(upload.received, end + 1)
    if (upload.received < total) {
      res.writeHead(308, { ...CORS, range: `bytes=0-${upload.received - 1}` })
      res.end()
      return
    }
    this.completeUpload(upload)
    res.writeHead(200, CORS)
    res.end()
  }

  /** The Mux Data endpoints the provider reads stats from, with `FAKE_MUX_DATA`'s audience. */
  private routeData(url: URL, req: IncomingMessage, res: ServerResponse): void {
    if (req.headers.authorization !== `Basic ${Buffer.from(`${this.tokenId}:${this.tokenSecret}`).toString('base64')}`) {
      return json(res, 401, muxError('unauthorized', 'Unauthorized request'))
    }
    if (!this.dataAccess) {
      return json(res, 403, muxError('forbidden', 'This access token does not have permission to access this resource'))
    }
    const frame = url.searchParams.getAll('timeframe[]').map(Number)
    if (frame.length !== 2 || frame.some((n) => !Number.isInteger(n)) || frame[0]! > frame[1]!) {
      return json(res, 400, muxError('bad_request', 'Invalid timeframe value provided'))
    }
    const assetFilter = url.searchParams
      .getAll('filters[]')
      .map((f) => /^asset_id:(.+)$/.exec(f)?.[1])
      .find(Boolean)
    const assets = assetFilter ? (this.assets.has(assetFilter) ? 1 : 0) : this.assets.size
    const groupBy = url.searchParams.get('group_by')
    const unit = groupBy === 'hour' ? HOUR_SECONDS : 86_400
    // Like Mux: the timeframe is snapped to whole buckets, the end extended to the end of its bucket.
    const start = Math.floor(frame[0]! / unit) * unit
    const end = Math.floor(frame[1]! / unit) * unit + unit - 1
    const hours = (from: number, to: number) => {
      const out: number[] = []
      for (let h = Math.ceil(from / HOUR_SECONDS) * HOUR_SECONDS; h <= to; h += HOUR_SECONDS) {
        out.push(h)
      }
      return out
    }
    const envelope = (data: unknown, rows: null | number) =>
      json(res, 200, { data, meta: { aggregation: 'view_start', granularity: groupBy ?? 'day' }, timeframe: [start, end], total_row_count: rows })
    const viewsIn = (from: number, to: number) => hours(from, to).length * FAKE_MUX_DATA.viewsPerHour * assets

    const heatmap = /^\/data\/v1\/engagement\/assets\/([^/]+)\/heatmap$/.exec(url.pathname)
    if (heatmap) {
      const known = this.assets.has(decodeURIComponent(heatmap[1]!))
      // Engagement falls from everyone at the start to 60% at the end; an asset without views is all zeros.
      return envelope({ asset_id: decodeURIComponent(heatmap[1]!), heatmap: Array.from({ length: known ? 10 : 100 }, (_v, i) => (known ? 1 - i * (0.4 / 9) : 0)) }, null)
    }
    const metric = /^\/data\/v1\/metrics\/([a-z_]+)\/(overall|timeseries|breakdown)$/.exec(url.pathname)
    if (!metric || !['playing_time', 'unique_viewers', 'views'].includes(metric[1]!)) {
      return json(res, 404, muxError('not_found', 'Not Found'))
    }
    const [, id, view] = metric
    const value = (from: number, to: number) => {
      const views = viewsIn(from, to)
      if (id === 'unique_viewers') {
        const days = new Set(hours(from, to).map((h) => Math.floor(h / 86_400)))
        return views ? days.size * assets : 0
      }
      return id === 'playing_time' ? views * FAKE_MUX_DATA.playingTimeMsPerView : views
    }
    if (view === 'overall') {
      const views = viewsIn(start, end)
      return envelope(
        {
          global_value: null,
          total_playing_time: views ? views * FAKE_MUX_DATA.playingTimeMsPerView : null,
          total_views: views,
          total_watch_time: views ? views * FAKE_MUX_DATA.playingTimeMsPerView : null,
          value: value(start, end),
        },
        null,
      )
    }
    if (view === 'timeseries') {
      if (groupBy !== 'day' && groupBy !== 'hour') {
        return json(res, 400, muxError('bad_request', 'group_by must be set'))
      }
      const rows: (null | number | string)[][] = []
      for (let t = start; t <= end; t += unit) {
        const views = viewsIn(t, t + unit - 1)
        rows.push([muxIso(t), views ? value(t, t + unit - 1) : null, views || null])
      }
      return envelope(rows, rows.length)
    }
    if (groupBy !== 'country') {
      return json(res, 400, muxError('bad_request', 'The fake breaks down by country only'))
    }
    const byCountry = new Map<string, number>()
    for (const h of hours(start, end)) {
      const country = FAKE_MUX_DATA.countries[(h / HOUR_SECONDS) % FAKE_MUX_DATA.countries.length]!
      byCountry.set(country, (byCountry.get(country) ?? 0) + FAKE_MUX_DATA.viewsPerHour * assets)
    }
    const rows = [...byCountry]
      .filter(([, views]) => views > 0)
      .sort(([, a], [, b]) => b - a)
      .slice(0, Number(url.searchParams.get('limit') ?? 25))
      .map(([field, views]) => {
        const ms = views * FAKE_MUX_DATA.playingTimeMsPerView
        return { field, negative_impact: 0, total_playing_time: ms, total_watch_time: ms, value: id === 'playing_time' ? ms : views, views }
      })
    return envelope(rows, rows.length)
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl || 'http://127.0.0.1')
    const method = (req.method ?? 'GET').toUpperCase()
    this.requests.push({ method, path: `${url.pathname}${url.search}` })

    if (method === 'OPTIONS') {
      res.writeHead(204, CORS)
      res.end()
      return
    }

    // ---- Test control, the same on every fake: POST /__fake/assets/:id/status { status, error? } ----
    const assetControl = /^\/__fake\/assets\/([^/]+)\/status$/.exec(url.pathname)
    if (assetControl && method === 'POST') {
      const id = decodeURIComponent(assetControl[1]!)
      if (!this.assets.has(id)) {
        return json(res, 404, muxError('not_found', 'Asset not found'), CORS)
      }
      const body = JSON.parse((await readBody(req)).toString() || '{}') as { error?: { code: string; message: string }; status?: VideoStatus }
      if (!body.status || !(body.status in NEUTRAL_TO_MUX)) {
        return json(res, 400, muxError('invalid_parameters', 'status is required'), CORS)
      }
      this.setStatus(id, body.status, body.error)
      return json(res, 200, { data: this.mustGet(id) }, CORS)
    }
    // ---- Test control (Mux fake only): POST /__fake/webhook { url, secret } ----
    if (url.pathname === '/__fake/webhook' && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString() || '{}') as { secret?: string; url?: null | string }
      this.setWebhook(body.url ?? null, body.secret)
      return json(res, 200, { data: { url: body.url ?? null } }, CORS)
    }

    const uploadMatch = /^\/upload\/([^/]+)$/.exec(url.pathname)
    if (uploadMatch && method === 'PUT') {
      return this.routeUpload(decodeURIComponent(uploadMatch[1]!), req, res)
    }

    if (method === 'GET' && (await this.routeDelivery(url, res))) {
      return
    }

    // ---- API ----
    if (url.pathname.startsWith('/data/v1/')) {
      return this.routeData(url, req, res)
    }
    if (!url.pathname.startsWith('/video/v1/') && !url.pathname.startsWith('/system/v1/')) {
      return json(res, 404, muxError('not_found', 'Not Found'))
    }
    const expected = `Basic ${Buffer.from(`${this.tokenId}:${this.tokenSecret}`).toString('base64')}`
    if (req.headers.authorization !== expected) {
      return json(res, 401, muxError('unauthorized', 'Unauthorized request'))
    }
    const raw = await readBody(req)
    let body: Record<string, any> = {}
    if (raw.length) {
      try {
        body = JSON.parse(raw.toString('utf8')) as Record<string, any>
      } catch {
        return json(res, 400, muxError('invalid_parameters', 'Invalid JSON'))
      }
    }
    const segments = url.pathname.split('/').filter(Boolean).slice(2) // drop "video|system", "v1"
    const [first, second, third, fourth, fifth] = segments

    if (url.pathname.startsWith('/system/v1/')) {
      if (first === 'signing-keys') {
        if (method === 'POST' && !second) {
          const { keyId, privateKey } = this.createSigningKey()
          return json(res, 201, { data: { created_at: String(Math.floor(Date.now() / 1000)), id: keyId, private_key: privateKey } })
        }
        if (method === 'GET' && !second) {
          return json(res, 200, { data: [...this.keys.keys()].map((id) => ({ created_at: '0', id })) })
        }
        if (method === 'DELETE' && second) {
          this.keys.delete(second)
          res.writeHead(204)
          res.end()
          return
        }
      }
      return json(res, 404, muxError('not_found', 'Not Found'))
    }

    if (first === 'uploads') {
      if (!second && method === 'POST') {
        if (typeof body.cors_origin !== 'string' || !body.cors_origin) {
          return json(res, 400, muxError('invalid_parameters', 'cors_origin is required'))
        }
        const invalid = this.invalidOverlay(body.new_asset_settings?.inputs)
        if (invalid) {
          return json(res, 400, muxError('invalid_parameters', invalid))
        }
        const id = newId()
        const upload: FakeUpload = {
          cors_origin: body.cors_origin,
          id,
          new_asset_settings: body.new_asset_settings ?? {},
          received: 0,
          status: 'waiting',
          ...(body.test ? { test: true } : {}),
          timeout: typeof body.timeout === 'number' ? body.timeout : 3600,
          url: `${this.baseUrl}/upload/${id}`,
        }
        this.uploads.set(id, upload)
        return json(res, 201, { data: this.publicUpload(upload) })
      }
      const upload = second ? this.uploads.get(second) : undefined
      if (!upload) {
        return json(res, 404, muxError('not_found', 'Upload not found'))
      }
      if (!third && method === 'GET') {
        return json(res, 200, { data: this.publicUpload(upload) })
      }
      if (third === 'cancel' && method === 'PUT') {
        if (upload.status !== 'waiting') {
          return json(res, 400, muxError('invalid_parameters', `Upload is ${upload.status}`))
        }
        upload.status = 'cancelled'
        return json(res, 200, { data: this.publicUpload(upload) })
      }
      return json(res, 404, muxError('not_found', 'Not Found'))
    }

    if (first !== 'assets') {
      return json(res, 404, muxError('not_found', 'Not Found'))
    }

    if (!second) {
      if (method === 'POST') {
        const input = Array.isArray(body.inputs) ? (body.inputs[0] as undefined | { url?: string }) : undefined
        if (!input?.url) {
          return json(res, 400, muxError('invalid_parameters', 'inputs[0].url is required'))
        }
        const invalid = this.invalidOverlay(body.inputs)
        if (invalid) {
          return json(res, 400, muxError('invalid_parameters', invalid))
        }
        const asset = this.newAsset(body as MuxNewAssetSettings)
        this.ingest(asset)
        return json(res, 201, { data: asset })
      }
      if (method === 'GET') {
        const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') ?? 25), 100))
        const cursor = url.searchParams.get('cursor')
        const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : (Math.max(1, Number(url.searchParams.get('page') ?? 1)) - 1) * limit
        let list = [...this.assets.values()].sort((a, b) => Number(b.created_at ?? 0) - Number(a.created_at ?? 0))
        const uploadId = url.searchParams.get('upload_id')
        if (uploadId) {
          list = list.filter((a) => a.upload_id === uploadId)
        }
        const page = list.slice(offset, offset + limit)
        const next = offset + limit < list.length ? Buffer.from(String(offset + limit)).toString('base64url') : null
        return json(res, 200, { data: page, next_cursor: next })
      }
    }

    const asset = second ? this.assets.get(second) : undefined
    if (!asset) {
      return json(res, 404, muxError('not_found', 'Asset not found'))
    }

    if (!third) {
      if (method === 'GET') {
        return json(res, 200, { data: asset })
      }
      if (method === 'PATCH') {
        if (body.thumbnail_time !== undefined) {
          // Like Mux: only on a ready asset, from 0 to just below its duration.
          const time = body.thumbnail_time as unknown
          if (asset.status !== 'ready') {
            return json(res, 400, muxError('invalid_parameters', 'thumbnail_time can only be set on a ready asset'))
          }
          if (typeof time !== 'number' || time < 0 || time >= (asset.duration ?? 0)) {
            return json(res, 400, muxError('invalid_parameters', 'thumbnail_time must be at least 0 and less than the duration'))
          }
        }
        if (body.meta && typeof body.meta === 'object') {
          asset.meta = body.meta as MuxAsset['meta']
        }
        if (typeof body.passthrough === 'string') {
          asset.passthrough = body.passthrough
        }
        if (typeof body.thumbnail_time === 'number') {
          asset.thumbnail_time = body.thumbnail_time
        }
        return json(res, 200, { data: asset })
      }
      if (method === 'DELETE') {
        this.assets.delete(asset.id)
        res.writeHead(204)
        res.end()
        return
      }
    }

    // DELETE /assets/:id/thumbnail-time: back to Mux's default frame.
    if (third === 'thumbnail-time' && !fourth && method === 'DELETE') {
      delete asset.thumbnail_time
      res.writeHead(204)
      res.end()
      return
    }

    // PUT /assets/:id/mp4-support: the deprecated MP4 setting (`none` removes it and its files).
    if (third === 'mp4-support' && !fourth && method === 'PUT') {
      const value = body.mp4_support as MuxMp4Support
      if (!['audio-only', 'audio-only,capped-1080p', 'capped-1080p', 'none', 'standard'].includes(value)) {
        return json(res, 400, muxError('invalid_parameters', 'mp4_support is invalid'))
      }
      if (value !== 'none' && asset.static_renditions?.files?.some((f) => f.id)) {
        return json(res, 400, muxError('invalid_parameters', 'mp4_support cannot be used on an asset with static renditions'))
      }
      this.setMp4Support(asset.id, value)
      return json(res, 200, { data: asset })
    }

    if (third === 'playback-ids') {
      if (!fourth && method === 'POST') {
        const policy = body.policy as MuxPlaybackPolicy
        if (policy !== 'public' && policy !== 'signed') {
          return json(res, 400, muxError('invalid_parameters', 'policy must be public or signed'))
        }
        const playback = { id: newId(), policy }
        asset.playback_ids = [...(asset.playback_ids ?? []), playback]
        return json(res, 201, { data: playback })
      }
      if (fourth && method === 'DELETE') {
        if (!asset.playback_ids?.some((p) => p.id === fourth)) {
          return json(res, 404, muxError('not_found', 'Playback ID not found'))
        }
        asset.playback_ids = asset.playback_ids.filter((p) => p.id !== fourth)
        res.writeHead(204)
        res.end()
        return
      }
    }

    if (third === 'tracks') {
      if (!fourth && method === 'POST') {
        if (typeof body.url !== 'string' || (body.type !== 'text' && body.type !== 'audio') || typeof body.language_code !== 'string') {
          return json(res, 400, muxError('invalid_parameters', 'url, type and language_code are required'))
        }
        if (asset.status !== 'ready') {
          return json(res, 400, muxError('invalid_parameters', 'Asset is not ready'))
        }
        if (body.type === 'audio') {
          const name = typeof body.name === 'string' && body.name ? body.name : body.language_code
          if (asset.tracks?.some((t) => t.type === 'audio' && t.name === name)) {
            return json(res, 400, muxError('invalid_parameters', `Track name '${name}' is not unique`))
          }
          const audio: MuxTrack = { id: newId(), language_code: body.language_code, name, status: 'preparing', type: 'audio' }
          asset.tracks = [...(asset.tracks ?? []), audio]
          this.trackSources.push({ assetId: asset.id, label: name, language: body.language_code, trackId: audio.id, type: 'audio', url: body.url })
          this.schedule(() => (audio.status = 'ready'), this.options.processingDelayMs)
          return json(res, 201, { data: audio })
        }
        const track: MuxTrack = {
          closed_captions: Boolean(body.closed_captions),
          id: newId(),
          language_code: body.language_code,
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          status: 'preparing',
          text_source: 'uploaded',
          text_type: 'subtitles',
          type: 'text',
        }
        asset.tracks = [...(asset.tracks ?? []), track]
        this.trackSources.push({ assetId: asset.id, language: body.language_code, trackId: track.id, url: body.url })
        this.schedule(() => {
          track.status = 'ready'
        }, this.options.processingDelayMs)
        return json(res, 201, { data: track })
      }
      const track = asset.tracks?.find((t) => t.id === fourth)
      if (!track) {
        return json(res, 404, muxError('not_found', 'Track not found'))
      }
      if (!fifth && method === 'PATCH') {
        if (typeof body.name === 'string' && asset.tracks!.some((t) => t !== track && t.type === track.type && t.name === body.name)) {
          return json(res, 400, muxError('invalid_parameters', `Track name '${body.name}' is not unique`))
        }
        Object.assign(track, typeof body.name === 'string' ? { name: body.name } : {}, typeof body.language_code === 'string' ? { language_code: body.language_code } : {})
        return json(res, 200, { data: track })
      }
      if (!fifth && method === 'DELETE') {
        if (track.type === 'video' || track.primary) {
          return json(res, 400, muxError('invalid_parameters', "Can't delete a primary audio track"))
        }
        asset.tracks = asset.tracks!.filter((t) => t !== track)
        res.writeHead(204)
        res.end()
        return
      }
      if (fifth === 'generate-subtitles' && method === 'POST') {
        if (track.type !== 'audio') {
          return json(res, 400, muxError('invalid_parameters', 'Subtitles can only be generated from an audio track'))
        }
        const requested = (Array.isArray(body.generated_subtitles) ? body.generated_subtitles : []) as { language_code?: string; name?: string }[]
        const created = requested.map(
          (s): MuxTrack => ({
            id: newId(),
            language_code: s.language_code === 'auto' ? (track.language_code ?? 'en') : s.language_code,
            name: s.name,
            status: 'preparing',
            text_source: 'generated_vod',
            text_type: 'subtitles',
            type: 'text',
          }),
        )
        asset.tracks = [...(asset.tracks ?? []), ...created]
        this.schedule(() => {
          for (const t of created) {
            t.status = 'ready'
          }
        }, this.options.processingDelayMs)
        return json(res, 201, { data: created })
      }
    }

    if (third === 'static-renditions') {
      if (!fourth && method === 'POST') {
        if (asset.mp4_support && asset.mp4_support !== 'none') {
          return json(res, 400, muxError('invalid_parameters', 'Static renditions cannot be created on an asset with mp4_support enabled'))
        }
        const resolution = body.resolution as MuxStaticRenditionResolution
        const name = RENDITION_FILES[resolution]
        if (!name) {
          return json(res, 400, muxError('invalid_parameters', 'The fake supports highest and audio-only'))
        }
        const files = asset.static_renditions?.files ?? []
        if (files.some((f) => f.resolution === resolution)) {
          return json(res, 400, muxError('invalid_parameters', 'Static rendition already exists'))
        }
        const file: MuxStaticRendition = {
          ext: name.endsWith('.m4a') ? 'm4a' : 'mp4',
          id: newId(),
          name,
          resolution,
          status: 'preparing',
          type: 'standard',
        }
        asset.static_renditions = { files: [...files, file] }
        this.schedule(() => {
          file.status = 'ready'
          void this.sendWebhook(this.event('video.asset.static_rendition.ready', 'asset', asset.id, { ...file, asset_id: asset.id }))
        }, this.options.processingDelayMs)
        return json(res, 201, { data: file })
      }
      if (fourth && method === 'DELETE') {
        const files = asset.static_renditions?.files ?? []
        if (!files.some((f) => f.id === fourth)) {
          return json(res, 404, muxError('not_found', 'Static rendition not found'))
        }
        asset.static_renditions = { files: files.filter((f) => f.id !== fourth) }
        res.writeHead(204)
        res.end()
        return
      }
    }

    return json(res, 404, muxError('not_found', 'Not Found'))
  }
}

/** Starts a fake Mux server. Remember to `await fake.stop()`. */
export const startFakeMux = (options?: FakeMuxOptions): Promise<FakeMux> => new FakeMux(options).start()
