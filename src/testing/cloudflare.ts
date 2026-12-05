import { generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import nodePath from 'node:path'

import type { VideoStatus } from '../core/status.js'
import type { CloudflareStreamOptions } from '../providers/cloudflare/options.js'
import type {
  StreamAudioTrack,
  StreamCaption,
  StreamDownloads,
  StreamVideo,
  StreamVideoState,
  StreamWatermark,
} from '../providers/cloudflare/types.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog, FakeServerOptions } from './types.js'

import { decodeTusMetadata, TUS_CHUNK_MULTIPLE } from '../providers/cloudflare/tus.js'
import { STREAM_VIDEO_STATES, STREAM_WATERMARK_POSITIONS } from '../providers/cloudflare/types.js'
import { createWebhookSignatureHeader, WEBHOOK_SIGNATURE_HEADER } from '../providers/cloudflare/webhook.js'

export type FakeCloudflareStreamOptions = {
  accountId?: string
  apiToken?: string
  /** Enforce Cloudflare's 256KiB tus chunk multiple. Default true. */
  enforceTusChunkMultiple?: boolean
} & FakeServerOptions

/** The options `cloudflareStream()` needs to talk to a fake running at `url`. */
export type FakeCloudflareProviderOptions = Pick<
  CloudflareStreamOptions,
  'accountId' | 'apiBaseUrl' | 'apiToken' | 'deliveryBaseUrl' | 'signingKey' | 'webhook'
>

const NEUTRAL_TO_STATE: Record<VideoStatus, StreamVideoState> = {
  error: 'error',
  processing: 'inprogress',
  queued: 'queued',
  ready: 'ready',
  waiting: 'pendingupload',
}

type FakeVideo = StreamVideo & {
  audio: StreamAudioTrack[]
  captions: StreamCaption[]
  downloads: StreamDownloads
  uploadLength?: number
  uploadOffset: number
}

export type FakeStreamRequestLog = FakeRequestLog

/** Minutes a video was watched in one hour from one country, as Cloudflare's analytics count them. */
export type FakeMinutesViewed = { country: string; minutes: number; /** Any time within the hour. */ time: Date | string; uid: string }

const DAY_MS = 86_400_000
/** Cloudflare's limits for `streamMinutesViewedAdaptiveGroups`: 32 days per query, 92 days back. */
const ANALYTICS_MAX_RANGE_MS = 32 * DAY_MS
const ANALYTICS_RETENTION_MS = 92 * DAY_MS

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const envelope = (result: unknown, extra: Record<string, unknown> = {}) => ({
  errors: [],
  messages: [],
  result,
  success: true,
  ...extra,
})

const failure = (code: number, message: string) => ({ errors: [{ code, message }], messages: [], result: null, success: false })

const CORS = {
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,HEAD,OPTIONS,PUT,DELETE',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable, stream-media-id',
}

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

/**
 * An in-memory fake of the Cloudflare Stream API, upload endpoints (basic + tus) and delivery
 * (manifests, iframe, thumbnails) for local development and tests – no Cloudflare account needed.
 *
 * ```ts
 * const fake = await startFakeCloudflareStream()
 * videoPlugin({ providers: [cloudflareStream(fake.providerOptions)] })
 * ```
 */
export class FakeCloudflareStream implements FakeProviderServer<FakeCloudflareProviderOptions> {
  /** The options `cloudflareStream()` needs to talk to a fake running at `url` (e.g. in another process). */
  static optionsForUrl(url: string, accountId = 'fake-account', apiToken = 'fake-token'): FakeCloudflareProviderOptions {
    const base = url.replace(/\/+$/, '')
    return { accountId, apiBaseUrl: `${base}/client/v4`, apiToken, deliveryBaseUrl: `${base}/delivery` }
  }

  readonly provider = 'cloudflare'
  readonly accountId: string
  readonly apiToken: string
  /**
   * Where each audio track's file came from (`POST …/audio/copy` `url`), for assertions. The fake
   * doesn't download it: the track becomes ready after the processing delay.
   */
  readonly audioSources: { assetId: string; label: string; trackId: string; url: string }[] = []
  /** Every request received (for assertions). */
  readonly requests: FakeStreamRequestLog[] = []
  readonly videos = new Map<string, FakeVideo>()
  /** Watermark profiles (`/stream/watermarks`). */
  readonly watermarks = new Map<string, StreamWatermark>()
  webhook: { notificationUrl: string; secret: string } | null = null
  /** Viewing data `POST /client/v4/graphql` answers from (see `addMinutesViewed`). */
  readonly minutesViewed: FakeMinutesViewed[] = []
  /** Answer analytics queries like Cloudflare does for a token without Account Analytics: Read. */
  denyAnalytics = false
  private baseUrl = ''
  private readonly keys = new Map<string, KeyObject>()
  private readonly options: Required<Omit<FakeCloudflareStreamOptions, 'accountId' | 'apiToken' | 'hlsFixtureDir' | 'port' | 'publicUrl'>> & {
    hlsFixtureDir?: string
    port: number
    publicUrl?: string
  }
  private server: Server | null = null
  private readonly timers = new Set<NodeJS.Timeout>()

  constructor(options: FakeCloudflareStreamOptions = {}) {
    this.accountId = options.accountId ?? 'fake-account'
    this.apiToken = options.apiToken ?? 'fake-token'
    this.options = {
      autoProcess: options.autoProcess ?? true,
      enforceTusChunkMultiple: options.enforceTusChunkMultiple ?? true,
      hlsFixtureDir: options.hlsFixtureDir,
      port: options.port ?? 0,
      processingDelayMs: options.processingDelayMs ?? 300,
      publicUrl: options.publicUrl?.replace(/\/+$/, '') || undefined,
    }
  }

  /** Base URL to pass as the plugin's `apiBaseUrl`. */
  get apiBaseUrl(): string {
    return `${this.baseUrl}/client/v4`
  }

  /** Pass as the plugin's `customerCode` so playback URLs point at the fake delivery server. */
  get deliveryBaseUrl(): string {
    return `${this.baseUrl}/delivery`
  }

  get url(): string {
    return this.baseUrl
  }

  get providerOptions(): FakeCloudflareProviderOptions {
    return FakeCloudflareStream.optionsForUrl(this.baseUrl, this.accountId, this.apiToken)
  }

  localSigningOptions(): Partial<FakeCloudflareProviderOptions> {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const keyId = randomBytes(16).toString('hex')
    this.keys.set(keyId, publicKey)
    return { signingKey: { keyId, pem: privateKey.export({ format: 'pem', type: 'pkcs1' }).toString() } }
  }

  webhookOptions(secret: string): Partial<FakeCloudflareProviderOptions> {
    return { webhook: { secret } }
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.route(req, res).catch((err: unknown) => {
        json(res, 500, failure(10000, (err as Error).message))
      })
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
    this.videos.clear()
    this.audioSources.length = 0
    this.watermarks.clear()
    this.requests.length = 0
    this.webhook = null
    this.keys.clear()
    this.minutesViewed.length = 0
    this.denyAnalytics = false
  }

  // ---------------------------------------------------------------------------
  // Test helpers
  // ---------------------------------------------------------------------------

  /** Creates a video directly (bypassing upload). */
  addVideo(partial: Partial<StreamVideo> = {}): FakeVideo {
    const video = this.newVideo(partial.status?.state ?? 'ready', partial)
    if (video.status?.state === 'ready') {
      this.markReady(video)
    }
    return video
  }

  /** Forces a video into a state (optionally with an error). */
  setState(uid: string, state: StreamVideoState, error?: { code: string; text: string }): FakeVideo {
    const video = this.mustGet(uid)
    if (state === 'ready') {
      this.markReady(video)
    } else {
      video.readyToStream = false
      video.status = {
        pctComplete: state === 'inprogress' ? '50.000000' : '0.000000',
        state,
        ...(error ? { errorReasonCode: error.code, errorReasonText: error.text } : {}),
      }
    }
    video.modified = new Date().toISOString()
    return video
  }

  /** Records viewing for the analytics API (`streamMinutesViewedAdaptiveGroups`). */
  addMinutesViewed(...rows: FakeMinutesViewed[]): void {
    this.minutesViewed.push(...rows)
  }

  /**
   * Answers the Stream queries of a GraphQL request: every `alias: streamMinutesViewedAdaptiveGroups(…)`
   * node, filtered by `uid` and `datetime_geq`/`datetime_lt` variables and grouped by its dimension
   * (`date`, `datetimeHour` or `clientCountryName`). Errors are shaped like Cloudflare's (HTTP 200).
   */
  private answerGraphql(body: { query?: string; variables?: Record<string, unknown> }): unknown {
    const vars = body.variables ?? {}
    const error = (message: string, code: string) => ({ data: null, errors: [{ extensions: { code }, message, path: null }] })
    if (this.denyAnalytics || vars.accountTag !== this.accountId) {
      return error('not authorized for that account', 'authz')
    }
    const nodes = /(\w+)\s*:\s*streamMinutesViewedAdaptiveGroups\(filter:\s*\{([^}]*)\}[^)]*\)\s*\{([^]*?)\}\s*\}/g
    const account: Record<string, unknown[]> = {}
    const now = Date.now()
    for (const [, alias, filter, selection] of (body.query ?? '').matchAll(nodes)) {
      const variable = (field: string) => {
        const name = new RegExp(`${field}:\\s*\\$(\\w+)`).exec(filter!)?.[1]
        return name ? (vars[name] as string | undefined) : undefined
      }
      const uid = variable('uid')
      const from = Date.parse(variable('datetime_geq') ?? '')
      const to = Date.parse(variable('datetime_lt') ?? '')
      if (Number.isNaN(from) || Number.isNaN(to)) {
        return error('the fake needs datetime_geq and datetime_lt filters', 'bad_request')
      }
      if (Math.min(to, now) - from > ANALYTICS_MAX_RANGE_MS) {
        return error(`account "${this.accountId}" cannot request a time range wider than 4w4d`, 'quota')
      }
      if (now - from > ANALYTICS_RETENTION_MS) {
        return error(`account "${this.accountId}" cannot request data older than 13w1d`, 'quota')
      }
      const dimension = ['datetimeHour', 'date', 'clientCountryName'].find((d) => new RegExp(`dimensions\\s*\\{\\s*${d}\\b`).test(selection!))!
      const groups = new Map<string, number>()
      for (const row of this.minutesViewed) {
        const t = new Date(row.time).getTime()
        if ((uid && row.uid !== uid) || t < from || t >= to) {
          continue
        }
        const hour = new Date(Math.floor(t / 3_600_000) * 3_600_000).toISOString().replace('.000Z', 'Z')
        const key = dimension === 'clientCountryName' ? row.country : dimension === 'date' ? hour.slice(0, 10) : hour
        groups.set(key, (groups.get(key) ?? 0) + row.minutes)
      }
      const rows = [...groups].map(([key, minutes]) => ({ dimensions: { [dimension]: key }, sum: { minutesViewed: minutes } }))
      account[alias!] = dimension === 'clientCountryName' ? rows.sort((a, b) => b.sum.minutesViewed - a.sum.minutesViewed) : rows.sort((a, b) => (String(a.dimensions[dimension]) < String(b.dimensions[dimension]) ? -1 : 1))
    }
    return { data: { viewer: { accounts: [account] } }, errors: null }
  }

  // Provider-neutral controls (FakeProviderServer)

  addAsset(input: FakeAssetInput = {}): { assetId: string } {
    const video = this.addVideo({
      ...(input.createdAt ? { created: input.createdAt } : {}),
      ...(input.creator ? { creator: input.creator } : {}),
      ...(input.title ? { meta: { name: input.title } } : {}),
      requireSignedURLs: Boolean(input.signedPlayback),
      status: { state: NEUTRAL_TO_STATE[input.status ?? 'ready'] },
    })
    return { assetId: video.uid }
  }

  assetIds(): string[] {
    return [...this.videos.keys()]
  }

  hasAsset(assetId: string): boolean {
    return this.videos.has(assetId)
  }

  removeAsset(assetId: string): void {
    this.videos.delete(assetId)
  }

  simulateUpload(ref: { assetId?: null | string }): { assetId: string } {
    const video = this.mustGet(ref.assetId ?? '')
    if (video.status?.state === 'pendingupload') {
      video.size = video.uploadLength ?? 1
      video.uploadOffset = video.size
      this.onUploaded(video)
    }
    return { assetId: video.uid }
  }

  setStatus(assetId: string, status: VideoStatus, error?: { code: string; message: string }): void {
    this.setState(assetId, NEUTRAL_TO_STATE[status], error ? { code: error.code, text: error.message } : undefined)
  }

  /** Builds a signed webhook body/header pair for a video, as Cloudflare would send it. */
  buildWebhook(
    uid: string,
    secret = this.webhook?.secret ?? 'fake-secret',
  ): { body: string; headers: Record<string, string>; signature: string } {
    const body = JSON.stringify(this.publicVideo(this.mustGet(uid)))
    const signature = createWebhookSignatureHeader(secret, body)
    return { body, headers: { 'content-type': 'application/json', [WEBHOOK_SIGNATURE_HEADER]: signature }, signature }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private mustGet(uid: string): FakeVideo {
    const video = this.videos.get(uid)
    if (!video) {
      throw new Error(`FakeCloudflareStream: unknown video ${uid}`)
    }
    return video
  }

  private newVideo(state: StreamVideoState, partial: Partial<StreamVideo> = {}): FakeVideo {
    const uid = partial.uid ?? randomBytes(16).toString('hex')
    const now = new Date().toISOString()
    const video: FakeVideo = {
      allowedOrigins: [],
      audio: [],
      captions: [],
      created: now,
      creator: null,
      downloads: {},
      duration: -1,
      input: { height: -1, width: -1 },
      maxDurationSeconds: null,
      meta: {},
      modified: now,
      playback: { dash: '', hls: '' },
      preview: `${this.deliveryBaseUrl}/${uid}/watch`,
      readyToStream: false,
      readyToStreamAt: null,
      requireSignedURLs: false,
      scheduledDeletion: null,
      size: 0,
      thumbnail: `${this.deliveryBaseUrl}/${uid}/thumbnails/thumbnail.jpg`,
      thumbnailTimestampPct: 0,
      uploaded: null,
      uploadExpiry: null,
      uploadOffset: 0,
      ...partial,
      status: { pctComplete: '0.000000', state, ...partial.status },
      uid,
    }
    video.playback = {
      dash: `${this.deliveryBaseUrl}/${uid}/manifest/video.mpd`,
      hls: `${this.deliveryBaseUrl}/${uid}/manifest/video.m3u8`,
    }
    this.videos.set(uid, video)
    return video
  }

  private markReady(video: FakeVideo) {
    const now = new Date().toISOString()
    video.status = { pctComplete: '100.000000', state: 'ready' }
    video.readyToStream = true
    video.readyToStreamAt = now
    video.duration = video.duration && video.duration > 0 ? video.duration : 5
    video.input = { height: 720, width: 1280 }
    video.uploaded ??= now
    video.modified = now
  }

  private schedule(fn: () => void, delay: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, delay)
    this.timers.add(timer)
  }

  private onUploaded(video: FakeVideo) {
    video.uploaded = new Date().toISOString()
    video.status = { pctComplete: '0.000000', state: 'queued' }
    if (!this.options.autoProcess) {
      return
    }
    const delay = this.options.processingDelayMs
    // Each automatic step only runs if nothing (e.g. a test's setState) moved the video meanwhile.
    this.schedule(() => {
      if (!this.videos.has(video.uid) || video.status?.state !== 'queued') {
        return
      }
      video.status = { pctComplete: '50.000000', state: 'inprogress' }
      this.schedule(() => {
        if (!this.videos.has(video.uid) || video.status?.state !== 'inprogress') {
          return
        }
        this.markReady(video)
        void this.sendWebhook(video)
      }, delay / 2)
    }, delay / 2)
  }

  private async sendWebhook(video: FakeVideo) {
    if (!this.webhook) {
      return
    }
    const body = JSON.stringify(this.publicVideo(video))
    await fetch(this.webhook.notificationUrl, {
      body,
      headers: {
        'content-type': 'application/json',
        'webhook-signature': createWebhookSignatureHeader(this.webhook.secret, body),
      },
      method: 'POST',
    }).catch(() => undefined)
  }

  private publicVideo(video: FakeVideo): StreamVideo {
    const { audio: _a, captions: _c, downloads: _d, uploadLength: _l, uploadOffset: _o, ...rest } = video
    return rest
  }

  private applySettings(video: FakeVideo, body: Record<string, unknown>) {
    if (typeof body.requireSignedURLs === 'boolean') {
      video.requireSignedURLs = body.requireSignedURLs
    }
    if (Array.isArray(body.allowedOrigins)) {
      video.allowedOrigins = body.allowedOrigins as string[]
    }
    if (typeof body.thumbnailTimestampPct === 'number') {
      video.thumbnailTimestampPct = body.thumbnailTimestampPct
    }
    if (body.meta && typeof body.meta === 'object') {
      video.meta = body.meta as Record<string, unknown>
    }
    if (typeof body.creator === 'string') {
      video.creator = body.creator
    }
    if (typeof body.maxDurationSeconds === 'number') {
      video.maxDurationSeconds = body.maxDurationSeconds
    }
    if (body.scheduledDeletion !== undefined) {
      video.scheduledDeletion = body.scheduledDeletion as null | string
    }
    const watermark = body.watermark as undefined | { uid?: unknown }
    if (watermark && typeof watermark.uid === 'string') {
      video.watermark = this.watermarkFor(watermark.uid)
    }
    video.modified = new Date().toISOString()
  }

  /** A video's `watermark`: the whole profile, as Cloudflare returns it (just the uid for unknown ones). */
  private watermarkFor(uid: string): StreamVideo['watermark'] {
    return { ...this.watermarks.get(uid), uid }
  }

  /** `POST /stream/watermarks` from a URL, with Cloudflare's checks. */
  private createWatermark(body: Record<string, unknown>): StreamWatermark | string {
    if (typeof body.url !== 'string' || !/^https?:\/\//.test(body.url)) {
      return 'url must be an http(s) URL'
    }
    // The fake doesn't download the image: a URL that doesn't name a PNG stands for one that isn't.
    if (!/\.png$/i.test(new URL(body.url).pathname)) {
      return 'Only PNG images are supported'
    }
    const settings: Record<string, number> = { opacity: 1, padding: 0.05, scale: 0.15 }
    for (const key of Object.keys(settings)) {
      const value = body[key] ?? settings[key]
      if (typeof value !== 'number' || !(value >= 0 && value <= 1)) {
        return `${key} must be between 0 and 1`
      }
      settings[key] = value
    }
    const position = (body.position as string | undefined) ?? 'upperRight'
    if (!(STREAM_WATERMARK_POSITIONS as readonly string[]).includes(position)) {
      return `position must be one of ${STREAM_WATERMARK_POSITIONS.join(', ')}`
    }
    const uid = randomBytes(16).toString('hex')
    const name = typeof body.name === 'string' ? body.name : ''
    const watermark = { ...settings, created: new Date().toISOString(), downloadedFrom: body.url, height: 100, name, position, size: 1000, uid, width: 100 }
    this.watermarks.set(uid, watermark as StreamWatermark)
    return watermark as StreamWatermark
  }

  /** Verifies a delivery id (uid or JWT) and returns the video, or an HTTP status on failure. */
  private resolveDelivery(id: string): FakeVideo | number {
    if (this.videos.has(id)) {
      const video = this.videos.get(id)!
      return video.requireSignedURLs ? 401 : video
    }
    const [h, p, s] = id.split('.')
    if (!h || !p || !s) {
      return 404
    }
    try {
      const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg?: string; kid?: string }
      const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as { exp?: number; nbf?: number; sub?: string }
      const key = header.kid ? this.keys.get(header.kid) : undefined
      if (header.alg !== 'RS256' || !key) {
        return 401
      }
      if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) {
        return 401
      }
      const now = Date.now() / 1000
      if (!payload.exp || payload.exp < now || (payload.nbf && payload.nbf > now)) {
        return 401
      }
      const video = payload.sub ? this.videos.get(payload.sub) : undefined
      return video ?? 404
    } catch {
      return 401
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.baseUrl)
    const method = (req.method ?? 'GET').toUpperCase()
    this.requests.push({ method, path: `${url.pathname}${url.search}` })

    if (method === 'OPTIONS') {
      res.writeHead(204, { ...CORS, 'tus-resumable': '1.0.0' })
      res.end()
      return
    }

    // ---- Test control, the same on every fake: POST /__fake/assets/:id/status { status, error? } ----
    const assetControl = /^\/__fake\/assets\/([^/]+)\/status$/.exec(url.pathname)
    if (assetControl && method === 'POST') {
      const id = decodeURIComponent(assetControl[1]!)
      if (!this.videos.has(id)) {
        return json(res, 404, failure(10003, 'Not Found'), CORS)
      }
      const body = JSON.parse((await readBody(req)).toString() || '{}') as {
        error?: { code: string; message: string }
        status?: VideoStatus
      }
      if (!body.status || !(body.status in NEUTRAL_TO_STATE)) {
        return json(res, 400, failure(10005, 'status is required'), CORS)
      }
      this.setStatus(id, body.status, body.error)
      return json(res, 200, envelope(this.publicVideo(this.mustGet(id))), CORS)
    }

    // ---- Test control (Cloudflare fake only): POST /__fake/videos/:uid/state { state, error? } ----
    const controlMatch = /^\/__fake\/videos\/([a-f0-9]+)\/state$/.exec(url.pathname)
    if (controlMatch && method === 'POST') {
      if (!this.videos.has(controlMatch[1]!)) {
        return json(res, 404, failure(10003, 'Not Found'), CORS)
      }
      const body = JSON.parse((await readBody(req)).toString() || '{}') as {
        error?: { code: string; text: string }
        state?: StreamVideoState
      }
      if (!body.state || !STREAM_VIDEO_STATES.includes(body.state)) {
        return json(res, 400, failure(10005, 'state is required'), CORS)
      }
      const video = this.setState(controlMatch[1]!, body.state, body.error)
      return json(res, 200, envelope(this.publicVideo(video)), CORS)
    }

    // ---- Test control (Cloudflare fake only): POST /__fake/videos/:uid/minutes-viewed { minutes, country?, time? } ----
    const viewedMatch = /^\/__fake\/videos\/([a-f0-9]+)\/minutes-viewed$/.exec(url.pathname)
    if (viewedMatch && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString() || '{}') as { country?: string; minutes?: number; time?: string }
      if (!(typeof body.minutes === 'number' && body.minutes > 0)) {
        return json(res, 400, failure(10005, 'minutes is required'), CORS)
      }
      this.addMinutesViewed({ country: body.country ?? 'US', minutes: body.minutes, time: body.time ?? new Date(), uid: viewedMatch[1]! })
      return json(res, 200, envelope({ ok: true }), CORS)
    }

    // ---- Basic browser upload: POST /upload/:uid (multipart, field "file") ----
    const uploadMatch = /^\/upload\/([a-f0-9]+)$/.exec(url.pathname)
    if (uploadMatch && method === 'POST') {
      const video = this.videos.get(uploadMatch[1]!)
      if (!video || video.status?.state !== 'pendingupload') {
        return json(res, 404, failure(10003, 'Not Found'), CORS)
      }
      const body = await readBody(req)
      const contentType = req.headers['content-type'] ?? ''
      if (!contentType.includes('multipart/form-data') || !body.includes(Buffer.from('name="file"'))) {
        return json(res, 400, failure(10005, 'Expected multipart upload with a "file" field'), CORS)
      }
      video.size = body.length
      // Like Cloudflare, the uploaded file's name replaces `meta.name`.
      const filename = /name="file"; filename="([^"]*)"/.exec(body.toString('latin1'))?.[1]
      if (filename) {
        video.meta = { ...video.meta, name: Buffer.from(filename, 'latin1').toString('utf8') }
      }
      this.onUploaded(video)
      res.writeHead(200, CORS)
      res.end()
      return
    }

    // ---- tus upload: HEAD/PATCH/DELETE /tus/:uid ----
    const tusMatch = /^\/tus\/([a-f0-9]+)$/.exec(url.pathname)
    if (tusMatch) {
      const video = this.videos.get(tusMatch[1]!)
      if (!video || video.uploadLength === undefined) {
        res.writeHead(404, CORS)
        res.end()
        return
      }
      const tusHeaders = {
        ...CORS,
        'tus-resumable': '1.0.0',
        'upload-length': String(video.uploadLength),
        'upload-offset': String(video.uploadOffset),
      }
      if (method === 'HEAD') {
        res.writeHead(200, { ...tusHeaders, 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (method === 'PATCH') {
        const offset = Number(req.headers['upload-offset'])
        if (offset !== video.uploadOffset) {
          res.writeHead(409, tusHeaders)
          res.end('offset mismatch')
          return
        }
        const chunk = await readBody(req)
        const isLast = offset + chunk.length >= video.uploadLength
        if (this.options.enforceTusChunkMultiple && !isLast && chunk.length % TUS_CHUNK_MULTIPLE !== 0) {
          res.writeHead(400, tusHeaders)
          res.end('chunk size must be a multiple of 256KiB')
          return
        }
        video.uploadOffset = Math.min(offset + chunk.length, video.uploadLength)
        video.size = video.uploadOffset
        if (video.uploadOffset >= video.uploadLength) {
          this.onUploaded(video)
        }
        res.writeHead(204, { ...tusHeaders, 'upload-offset': String(video.uploadOffset) })
        res.end()
        return
      }
      if (method === 'DELETE') {
        // tus termination: a cancelled upload is discarded.
        this.videos.delete(video.uid)
        res.writeHead(204, { ...CORS, 'tus-resumable': '1.0.0' })
        res.end()
        return
      }
    }

    // ---- Delivery ----
    const deliveryMatch = /^\/delivery\/([^/]+)\/(.+)$/.exec(url.pathname)
    if (deliveryMatch && method === 'GET') {
      const resolved = this.resolveDelivery(decodeURIComponent(deliveryMatch[1]!))
      if (typeof resolved === 'number') {
        res.writeHead(resolved, CORS)
        res.end(resolved === 401 ? 'Unauthorized' : 'Not Found')
        return
      }
      const asset = deliveryMatch[2]!
      const fixtureFile = /^manifest\/([\w-]+\.(?:m3u8|m4s|mp4))$/.exec(asset)?.[1]
      if (fixtureFile && this.options.hlsFixtureDir) {
        try {
          const body = await readFile(nodePath.join(this.options.hlsFixtureDir, fixtureFile))
          const type = fixtureFile.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : fixtureFile.endsWith('.m4s') ? 'video/iso.segment' : 'video/mp4'
          res.writeHead(200, { ...CORS, 'content-type': type })
          res.end(body)
        } catch {
          res.writeHead(404, CORS)
          res.end('Not Found')
        }
        return
      }
      if (asset === 'manifest/video.m3u8') {
        res.writeHead(200, { ...CORS, 'content-type': 'application/vnd.apple.mpegurl' })
        res.end('#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-ENDLIST\n')
        return
      }
      if (asset === 'manifest/video.mpd') {
        res.writeHead(200, { ...CORS, 'content-type': 'application/dash+xml' })
        res.end('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"/>')
        return
      }
      if (asset === 'iframe' || asset === 'watch') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end(
          `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font:14px sans-serif;display:grid;place-items:center;height:100vh"><div data-testid="fake-player">Fake Stream player: ${resolved.uid}</div></body></html>`,
        )
        return
      }
      if (asset === 'thumbnails/thumbnail.gif') {
        // Animated thumbnails: a 1×1 GIF is enough for players and tests.
        res.writeHead(200, { ...CORS, 'content-type': 'image/gif' })
        res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))
        return
      }
      if (asset.startsWith('thumbnails/')) {
        res.writeHead(200, { ...CORS, 'content-type': 'image/svg+xml' })
        res.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#334"/><polygon points="65,30 65,60 95,45" fill="#fff"/></svg>',
        )
        return
      }
      if (asset.startsWith('downloads/')) {
        res.writeHead(resolved.downloads.default?.status === 'ready' ? 200 : 404, { 'content-type': 'video/mp4' })
        res.end()
        return
      }
      if (asset.startsWith('captions/')) {
        res.writeHead(200, { ...CORS, 'content-type': 'text/vtt' })
        res.end('WEBVTT\n')
        return
      }
      res.writeHead(404)
      res.end()
      return
    }

    // ---- GraphQL Analytics: POST /client/v4/graphql ----
    if (url.pathname === '/client/v4/graphql' && method === 'POST') {
      if (req.headers.authorization !== `Bearer ${this.apiToken}`) {
        // Cloudflare answers a token it doesn't know with its REST-style envelope.
        return json(res, 400, failure(9106, 'Authentication failed (status: 400)'))
      }
      return json(res, 200, this.answerGraphql(JSON.parse((await readBody(req)).toString('utf8') || '{}') as never))
    }

    // ---- API ----
    const apiPrefix = `/client/v4/accounts/${this.accountId}/stream`
    if (!url.pathname.startsWith(apiPrefix)) {
      return json(res, 404, failure(7003, 'Could not route to the requested resource'))
    }
    if (req.headers.authorization !== `Bearer ${this.apiToken}`) {
      return json(res, 403, failure(10002, 'Authorization Failure'))
    }
    const path = url.pathname.slice(apiPrefix.length) || '/'
    const segments = path.split('/').filter(Boolean)
    const rawBody = await readBody(req)
    const contentType = req.headers['content-type'] ?? ''
    const body = (contentType.includes('application/json') && rawBody.length
      ? JSON.parse(rawBody.toString('utf8'))
      : {}) as Record<string, unknown>

    // POST /stream?direct_user=true  (tus creation). Basic server uploads go through /direct_upload.
    if (segments.length === 0 && method === 'POST') {
      if (req.headers['tus-resumable']) {
        const length = Number(req.headers['upload-length'])
        if (!(length > 0)) {
          return json(res, 400, failure(10005, 'Upload-Length required'))
        }
        const meta = decodeTusMetadata(req.headers['upload-metadata'] as string | undefined)
        const video = this.newVideo('pendingupload', {
          creator: (req.headers['upload-creator'] as string | undefined) ?? null,
          maxDurationSeconds: meta.maxdurationseconds ? Number(meta.maxdurationseconds) : null,
          meta: typeof meta.name === 'string' ? { name: meta.name } : {},
          requireSignedURLs: meta.requiresignedurls === true,
          ...(typeof meta.allowedorigins === 'string' ? { allowedOrigins: meta.allowedorigins.split(',') } : {}),
          ...(typeof meta.expiry === 'string' ? { uploadExpiry: meta.expiry } : {}),
          ...(typeof meta.scheduleddeletion === 'string' ? { scheduledDeletion: meta.scheduleddeletion } : {}),
          ...(typeof meta.thumbnailtimestamppct === 'string' ? { thumbnailTimestampPct: Number(meta.thumbnailtimestamppct) } : {}),
          ...(typeof meta.watermark === 'string' ? { watermark: this.watermarkFor(meta.watermark) } : {}),
        })
        video.uploadLength = length
        res.writeHead(201, {
          ...CORS,
          location: `${this.baseUrl}/tus/${video.uid}`,
          'stream-media-id': video.uid,
          'tus-resumable': '1.0.0',
        })
        res.end()
        return
      }
      return json(res, 400, failure(10005, 'Unsupported upload'))
    }

    // GET /stream (list)
    if (segments.length === 0 && method === 'GET') {
      let list = [...this.videos.values()]
      const creator = url.searchParams.get('creator')
      const status = url.searchParams.get('status')
      if (creator) {
        list = list.filter((v) => v.creator === creator)
      }
      if (status) {
        list = list.filter((v) => v.status?.state === status)
      }
      const before = url.searchParams.get('before')
      const after = url.searchParams.get('after')
      if (before) {
        list = list.filter((v) => (v.created ?? '') < before)
      }
      if (after) {
        list = list.filter((v) => (v.created ?? '') > after)
      }
      const asc = url.searchParams.get('asc') === 'true'
      list.sort((a, b) => ((a.created ?? '') < (b.created ?? '') ? -1 : 1) * (asc ? 1 : -1))
      const limit = Number(url.searchParams.get('limit') ?? 1000)
      return json(res, 200, envelope(list.slice(0, limit).map((v) => this.publicVideo(v)), { total: list.length }))
    }

    const [first, second, third, fourth] = segments

    if (first === 'direct_upload' && method === 'POST') {
      const video = this.newVideo('pendingupload')
      this.applySettings(video, body)
      video.uploadExpiry = (body.expiry as string | undefined) ?? null
      return json(res, 200, envelope({ uid: video.uid, uploadURL: `${this.baseUrl}/upload/${video.uid}` }))
    }

    if (first === 'copy' && method === 'POST') {
      if (typeof body.input !== 'string') {
        return json(res, 400, failure(10005, 'input is required'))
      }
      const video = this.newVideo('downloading')
      this.applySettings(video, body)
      this.schedule(() => this.videos.has(video.uid) && this.onUploaded(video), 10)
      return json(res, 200, envelope(this.publicVideo(video)))
    }

    if (first === 'watermarks') {
      if (method === 'POST' && !second) {
        const created = this.createWatermark(body)
        return typeof created === 'string' ? json(res, 400, failure(10005, created)) : json(res, 200, envelope(created))
      }
      const watermark = second ? this.watermarks.get(second) : undefined
      if (!watermark) {
        return json(res, 404, failure(10003, 'Not Found'))
      }
      if (method === 'GET') {
        return json(res, 200, envelope(watermark))
      }
      if (method === 'DELETE') {
        this.watermarks.delete(watermark.uid)
        return json(res, 200, envelope(''))
      }
    }

    if (first === 'keys') {
      if (method === 'POST' && !second) {
        const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
        const id = randomBytes(16).toString('hex')
        this.keys.set(id, publicKey)
        return json(
          res,
          200,
          envelope({
            created: new Date().toISOString(),
            id,
            jwk: Buffer.from(JSON.stringify(privateKey.export({ format: 'jwk' }))).toString('base64'),
            pem: Buffer.from(privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()).toString('base64'),
          }),
        )
      }
      if (method === 'GET' && !second) {
        return json(res, 200, envelope([...this.keys.keys()].map((id) => ({ id }))))
      }
      if (method === 'DELETE' && second) {
        this.keys.delete(second)
        return json(res, 200, envelope(''))
      }
    }

    if (first === 'webhook') {
      if (method === 'PUT') {
        this.webhook = { notificationUrl: String(body.notificationUrl), secret: randomBytes(16).toString('hex') }
        return json(res, 200, envelope({ ...this.webhook, modified: new Date().toISOString() }))
      }
      if (method === 'GET') {
        return this.webhook
          ? json(res, 200, envelope(this.webhook))
          : json(res, 404, failure(10003, 'Not Found'))
      }
      if (method === 'DELETE') {
        this.webhook = null
        return json(res, 200, envelope(''))
      }
    }

    if (first === 'storage-usage' && method === 'GET') {
      const minutes = [...this.videos.values()].reduce((sum, v) => sum + Math.max(v.duration ?? 0, 0) / 60, 0)
      return json(res, 200, envelope({ totalStorageMinutes: minutes, totalStorageMinutesLimit: 1000, videoCount: this.videos.size }))
    }

    const video = first ? this.videos.get(first) : undefined
    if (!video) {
      return json(res, 404, failure(10003, 'Not Found'))
    }

    if (!second) {
      if (method === 'GET') {
        return json(res, 200, envelope(this.publicVideo(video)))
      }
      if (method === 'POST') {
        this.applySettings(video, body)
        return json(res, 200, envelope(this.publicVideo(video)))
      }
      if (method === 'DELETE') {
        this.videos.delete(video.uid)
        res.writeHead(200)
        res.end()
        return
      }
    }

    if (second === 'token' && method === 'POST') {
      // Cloudflare-minted tokens: emulate by signing with an internal key
      let kid = [...this.keys.keys()][0]
      if (!kid) {
        const created = generateKeyPairSync('rsa', { modulusLength: 2048 })
        kid = 'internal'
        this.keys.set(kid, created.publicKey)
        ;(this as unknown as { internalKey: KeyObject }).internalKey = created.privateKey
      }
      const internal = (this as unknown as { internalKey?: KeyObject }).internalKey
      if (!internal) {
        return json(res, 500, failure(10000, 'no internal key'))
      }
      const { signStreamToken } = await import('../providers/cloudflare/signing.js')
      const exp = typeof body.exp === 'number' ? body.exp : Math.floor(Date.now() / 1000) + 3600
      const token = signStreamToken({
        expiresIn: Math.max(1, exp - Math.floor(Date.now() / 1000)),
        keyId: kid,
        pem: internal.export({ format: 'pem', type: 'pkcs1' }).toString(),
        videoUID: video.uid,
      })
      return json(res, 200, envelope({ token }))
    }

    if (second === 'captions') {
      if (!third && method === 'GET') {
        return json(res, 200, envelope(video.captions))
      }
      if (third && !fourth && method === 'PUT') {
        if (!contentType.includes('multipart/form-data') || !rawBody.includes(Buffer.from('WEBVTT'))) {
          return json(res, 400, failure(10005, 'Expected a WebVTT file'))
        }
        const caption: StreamCaption = { generated: false, label: third, language: third, status: 'ready' }
        video.captions = [...video.captions.filter((c) => c.language !== third), caption]
        return json(res, 200, envelope(caption))
      }
      if (third && fourth === 'generate' && method === 'POST') {
        const caption: StreamCaption = { generated: true, label: `${third} (auto-generated)`, language: third, status: 'inprogress' }
        video.captions = [...video.captions.filter((c) => c.language !== third), caption]
        this.schedule(() => {
          caption.status = 'ready'
        }, this.options.processingDelayMs)
        return json(res, 200, envelope(caption))
      }
      if (third && fourth === 'vtt' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/vtt' })
        res.end('WEBVTT\n')
        return
      }
      if (third && !fourth && method === 'DELETE') {
        video.captions = video.captions.filter((c) => c.language !== third)
        return json(res, 200, envelope(''))
      }
    }

    // Like Cloudflare: labels needn't be unique, `default: false` is ignored and the default can't be deleted.
    if (second === 'audio') {
      const track = video.audio.find((t) => t.uid === third)
      if (!third && method === 'GET') {
        return json(res, 200, envelope({ audio: video.audio }))
      }
      if (third === 'copy' && method === 'POST') {
        if (typeof body.label !== 'string' || !body.label || typeof body.url !== 'string') {
          return json(res, 400, failure(10005, 'label and url are required'))
        }
        const added: StreamAudioTrack = { default: false, label: body.label, status: 'queued', uid: randomBytes(16).toString('hex') }
        video.audio.push(added)
        this.audioSources.push({ assetId: video.uid, label: body.label, trackId: added.uid, url: body.url })
        this.schedule(() => (added.status = 'ready'), this.options.processingDelayMs)
        return json(res, 200, envelope(added))
      }
      if (!track) {
        return json(res, 404, failure(10003, 'Audio track not found'))
      }
      if (method === 'PATCH') {
        if (typeof body.label === 'string' && body.label) {
          track.label = body.label
        }
        if (body.default === true) {
          video.audio.forEach((t) => (t.default = t === track))
        }
        return json(res, 200, envelope(track))
      }
      if (method === 'DELETE') {
        if (track.default) {
          return json(res, 400, failure(10005, 'Unable to delete default audio. Please assign another audio as default prior to deletion.'))
        }
        video.audio = video.audio.filter((t) => t !== track)
        return json(res, 200, envelope('ok'))
      }
    }

    if (second === 'downloads') {
      if (!third && method === 'GET') {
        return json(res, 200, envelope(video.downloads))
      }
      if (method === 'POST' && (!third || third === 'audio')) {
        const type = third === 'audio' ? 'audio' : 'default'
        const ext = type === 'audio' ? 'audio.m4a' : 'default.mp4'
        const entry = { percentComplete: 0, status: 'inprogress' as const, url: `${this.deliveryBaseUrl}/${video.uid}/downloads/${ext}` }
        video.downloads[type] = entry
        this.schedule(() => {
          // A download deleted (or replaced) before it finished must stay that way.
          if (video.downloads[type] === entry) video.downloads[type] = { ...entry, percentComplete: 100, status: 'ready' }
        }, this.options.processingDelayMs)
        return json(res, 200, envelope({ [type]: entry }))
      }
      if (method === 'DELETE' && (third === 'default' || third === 'audio')) {
        delete video.downloads[third]
        return json(res, 200, envelope(''))
      }
    }

    return json(res, 404, failure(10003, 'Not Found'))
  }
}

/** Starts a fake Cloudflare Stream server. Remember to `await fake.stop()`. */
export const startFakeCloudflareStream = (options?: FakeCloudflareStreamOptions): Promise<FakeCloudflareStream> =>
  new FakeCloudflareStream(options).start()
