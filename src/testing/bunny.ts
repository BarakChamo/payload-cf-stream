import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import nodePath from 'node:path'

import type { VideoStatus } from '../core/status.js'
import type { BunnyStreamOptions } from '../providers/bunny/options.js'
import type { BunnyCaption, BunnyVideo, BunnyWebhookPayload } from '../providers/bunny/types.js'
import type { FakeAssetInput, FakeProviderServer, FakeRequestLog, FakeServerOptions } from './types.js'

import { NEUTRAL_TO_BUNNY_WEBHOOK_STATUS } from '../providers/bunny/mapping.js'
import { embedViewToken, hexEquals, parseDirectoryToken, tusUploadSignature, verifyCdnToken } from '../providers/bunny/signing.js'
import { BUNNY_ISSUE_CODES, BUNNY_VIDEO_STATUS, BUNNY_WEBHOOK_STATUS } from '../providers/bunny/types.js'
import { bunnyWebhookHeaders } from '../providers/bunny/webhook.js'
import { decodeTusMetadata } from '../providers/cloudflare/tus.js'

export type FakeBunnyStreamOptions = {
  apiKey?: string
  cdnTokenKey?: string
  embedTokenKey?: string
  libraryId?: string
  /** Largest `itemsPerPage` the list endpoint honours (Bunny: 1000). Lower it to test pagination. */
  maxItemsPerPage?: number
  readOnlyApiKey?: string
} & FakeServerOptions

/** The options `bunnyStream()` needs to talk to a fake running at `url`. */
export type FakeBunnyProviderOptions = Pick<
  BunnyStreamOptions,
  'apiBaseUrl' | 'apiKey' | 'cdnHostname' | 'cdnTokenKey' | 'embedBaseUrl' | 'embedTokenKey' | 'libraryId' | 'webhookSecret'
>

/** Library settings, which Bunny manages per library (not per video). */
export type FakeBunnyLibrary = {
  /** `EnableMP4Fallback`: videos finished from now on get `play_{height}p.mp4` files. */
  mp4Fallback: boolean
  /** The player's attention heatmap (`/videos/{id}/heatmap` is empty when off). */
  heatmap: boolean
  /** Embed view and CDN token authentication. */
  tokenAuth: boolean
  /** Where finished/failed notifications go (`WebhookUrl`). */
  webhookUrl: null | string
  /** Key that signs webhooks; Bunny uses the library's Read-Only API key. */
  webhookSecret: string
}

type FakeVideo = BunnyVideo & {
  captionFiles: Map<string, string>
  /** The image URL last set as the thumbnail, if any. */
  customThumbnailUrl?: string
  /** What the current thumbnail was copied from: `thumbnail_N.jpg` or an image URL. */
  thumbnailSource?: string
  upload?: { length: number; offset: number }
}

/** Watch time per view in the fake's statistics, in seconds (Bunny's unit). */
export const FAKE_BUNNY_WATCH_SECONDS = 30

const CORS = {
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,HEAD,OPTIONS,PUT,DELETE',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable',
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...CORS, ...headers })
  res.end(JSON.stringify(body))
}

const statusModel = (statusCode: number, message: string) => ({ message, statusCode, success: statusCode < 400 })

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

/** Bunny's dates have no time zone. */
const bunnyNow = () => new Date().toISOString().replace(/Z$/, '')

const IMAGE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#433"/><polygon points="65,30 65,60 95,45" fill="#fff"/></svg>'

/**
 * An in-memory fake of Bunny Stream for local development and tests: the Stream API, the tus upload
 * endpoint (with signature checks), a library CDN (HLS, thumbnails, previews, MP4 fallback, captions)
 * and the embed player, with token authentication when the library has it on. No Bunny account needed.
 *
 * ```ts
 * const fake = await startFakeBunnyStream()
 * videoPlugin({ providers: [bunnyStream(fake.providerOptions)] })
 * ```
 */
export class FakeBunnyStream implements FakeProviderServer<FakeBunnyProviderOptions> {
  /** The options `bunnyStream()` needs to talk to a fake running at `url` (e.g. in another process). */
  static optionsForUrl(url: string, libraryId = '424242', apiKey = 'fake-bunny-api-key'): FakeBunnyProviderOptions {
    const base = url.replace(/\/+$/, '')
    return { apiBaseUrl: base, apiKey, cdnHostname: `${base}/cdn`, embedBaseUrl: base, libraryId }
  }

  readonly provider = 'bunny'
  readonly apiKey: string
  readonly cdnTokenKey: string
  readonly embedTokenKey: string
  readonly libraryId: string
  readonly library: FakeBunnyLibrary
  readonly readOnlyApiKey: string
  readonly requests: FakeRequestLog[] = []
  readonly videos = new Map<string, FakeVideo>()
  /** Webhooks the fake sent (for assertions). */
  readonly sentWebhooks: BunnyWebhookPayload[] = []
  private baseUrl = ''
  private readonly options: { autoProcess: boolean; hlsFixtureDir?: string; maxItemsPerPage: number; port: number; processingDelayMs: number; publicUrl?: string }
  private server: null | Server = null
  private readonly timers = new Set<NodeJS.Timeout>()

  constructor(options: FakeBunnyStreamOptions = {}) {
    this.libraryId = options.libraryId ?? '424242'
    this.apiKey = options.apiKey ?? 'fake-bunny-api-key'
    this.readOnlyApiKey = options.readOnlyApiKey ?? 'fake-bunny-read-only-key'
    this.embedTokenKey = options.embedTokenKey ?? 'fake-bunny-embed-token-key'
    this.cdnTokenKey = options.cdnTokenKey ?? 'fake-bunny-cdn-token-key'
    this.library = { heatmap: true, mp4Fallback: false, tokenAuth: false, webhookSecret: this.readOnlyApiKey, webhookUrl: null }
    this.options = {
      autoProcess: options.autoProcess ?? true,
      hlsFixtureDir: options.hlsFixtureDir,
      maxItemsPerPage: options.maxItemsPerPage ?? 1000,
      port: options.port ?? 0,
      processingDelayMs: options.processingDelayMs ?? 300,
      publicUrl: options.publicUrl?.replace(/\/+$/, '') || undefined,
    }
  }

  get url(): string {
    return this.baseUrl
  }

  get cdnBaseUrl(): string {
    return `${this.baseUrl}/cdn`
  }

  get providerOptions(): FakeBunnyProviderOptions {
    return FakeBunnyStream.optionsForUrl(this.baseUrl, this.libraryId, this.apiKey)
  }

  /** Turns on the library's token authentication and returns the keys that sign for it. */
  localSigningOptions(): Partial<FakeBunnyProviderOptions> {
    this.library.tokenAuth = true
    return { cdnTokenKey: this.cdnTokenKey, embedTokenKey: this.embedTokenKey }
  }

  /** Webhooks from this fake are signed with `secret` (on Bunny: the library's Read-Only API key). */
  webhookOptions(secret: string): Partial<FakeBunnyProviderOptions> {
    this.library.webhookSecret = secret
    return { webhookSecret: secret }
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      this.route(req, res).catch((err: unknown) => json(res, 500, statusModel(500, (err as Error).message)))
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
    this.requests.length = 0
    this.sentWebhooks.length = 0
    Object.assign(this.library, { heatmap: true, mp4Fallback: false, tokenAuth: false, webhookSecret: this.readOnlyApiKey, webhookUrl: null })
  }

  // ---------------------------------------------------------------------------
  // Test helpers
  // ---------------------------------------------------------------------------

  /** Creates a video directly (bypassing upload). Ready unless `status` says otherwise. Untitled videos are named by their id. */
  addVideo(partial: Partial<BunnyVideo> = {}): FakeVideo {
    const video = this.newVideo(partial.title ?? '', partial)
    if ((partial.status ?? BUNNY_VIDEO_STATUS.Finished) === BUNNY_VIDEO_STATUS.Finished) {
      this.markReady(video)
    }
    return video
  }

  addAsset(input: FakeAssetInput = {}): { assetId: string } {
    const video = this.addVideo({
      ...(input.createdAt ? { dateUploaded: input.createdAt.replace(/Z$/, '') } : {}),
      ...(input.creator ? { metaTags: [{ property: 'creator', value: input.creator }] } : {}),
      status: BUNNY_VIDEO_STATUS.Created,
      ...(input.title ? { title: input.title } : {}),
    })
    // `signedPlayback` is a library setting on Bunny: see `library.tokenAuth`.
    this.setStatus(video.guid, input.status ?? 'ready')
    return { assetId: video.guid }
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
    if (video.status === BUNNY_VIDEO_STATUS.Created) {
      video.storageSize = video.upload?.length ?? 1
      this.onUploaded(video)
    }
    return { assetId: video.guid }
  }

  setStatus(assetId: string, status: VideoStatus, error?: { code: string; message: string }): void {
    const video = this.mustGet(assetId)
    video.transcodingMessages = []
    switch (status) {
      case 'error': {
        video.status = BUNNY_VIDEO_STATUS.Error
        const issueCode = Math.max(0, (BUNNY_ISSUE_CODES as readonly string[]).indexOf(error?.code ?? ''))
        video.transcodingMessages = [
          {
            issueCode,
            level: 3,
            message: error?.message ?? 'Encoding failed',
            timeStamp: bunnyNow(),
            value: issueCode ? '' : (error?.code ?? ''),
          },
        ]
        break
      }
      case 'processing':
        video.status = BUNNY_VIDEO_STATUS.Transcoding
        video.encodeProgress = 50
        break
      case 'queued':
        video.status = BUNNY_VIDEO_STATUS.Uploaded
        video.encodeProgress = 0
        break
      case 'ready':
        this.markReady(video)
        break
      case 'waiting':
        video.status = BUNNY_VIDEO_STATUS.Created
        video.encodeProgress = 0
        break
    }
  }

  /** A signed webhook for a video's current state, as Bunny sends it. */
  buildWebhook(
    assetId: string,
    secret = this.library.webhookSecret,
    overrides: Partial<BunnyWebhookPayload> = {},
  ): { body: string; headers: Record<string, string>; payload: BunnyWebhookPayload } {
    const payload = this.webhookPayload(this.mustGet(assetId), undefined, overrides)
    const body = JSON.stringify(payload)
    return { body, headers: bunnyWebhookHeaders(secret, body), payload }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private mustGet(guid: string): FakeVideo {
    const video = this.videos.get(guid)
    if (!video) {
      throw new Error(`FakeBunnyStream: unknown video ${guid}`)
    }
    return video
  }

  private newVideo(title: string, partial: Partial<BunnyVideo> = {}): FakeVideo {
    const guid = partial.guid ?? randomUUID()
    const video: FakeVideo = {
      availableResolutions: null,
      averageWatchTime: 0,
      captionFiles: new Map(),
      captions: [],
      collectionId: null,
      dateUploaded: bunnyNow(),
      encodeProgress: 0,
      framerate: 0,
      hasMP4Fallback: false,
      height: 0,
      isPublic: false,
      length: 0,
      metaTags: [],
      outputCodecs: 'x264',
      status: BUNNY_VIDEO_STATUS.Created,
      storageSize: 0,
      thumbnailCount: 0,
      thumbnailFileName: 'thumbnail.jpg',
      totalWatchTime: 0,
      transcodingMessages: [],
      videoLibraryId: Number(this.libraryId),
      views: 0,
      width: 0,
      ...partial,
      guid,
      title: title || guid,
    }
    this.videos.set(guid, video)
    return video
  }

  private markReady(video: FakeVideo) {
    video.status = BUNNY_VIDEO_STATUS.Finished
    video.encodeProgress = 100
    video.length = video.length > 0 ? video.length : 5
    video.width = 1280
    video.height = 720
    video.framerate = 30
    video.availableResolutions = '240p,360p,720p'
    video.thumbnailCount = 5
    video.storageSize ||= 1024
    video.hasMP4Fallback = this.library.mp4Fallback
  }

  /**
   * `GET /library/{id}/statistics`, like Bunny: whole UTC days from `dateFrom` through `dateTo`,
   * daily or hourly, at most a year back. Deterministic: every finished video gets one view and
   * `FAKE_BUNNY_WATCH_SECONDS` of watch time per hour, two thirds of views from the US and a third
   * from Germany (by hour, rounded down).
   */
  private statistics(res: ServerResponse, params: URLSearchParams) {
    const DAY = 86_400_000
    const day = (value: null | string, fallback: number) => {
      const t = value ? Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(value) || !value.includes('T') ? value : `${value}Z`) : Number.NaN
      return Math.floor((Number.isNaN(t) ? fallback : t) / DAY) * DAY
    }
    const now = Date.now()
    const earliest = day(null, now - 365 * DAY)
    const to = day(params.get('dateTo'), now)
    if (to < earliest) {
      return json(res, 400, statusModel(400, 'Cannot request statistics older than 1 year.'))
    }
    const from = Math.max(earliest, day(params.get('dateFrom'), now - 30 * DAY))
    const guid = params.get('videoGuid')
    if (guid && !this.videos.has(guid)) {
      return json(res, 404, { status: 404, title: 'Not Found' })
    }
    const videos = [...this.videos.values()].filter((v) => (!guid || v.guid === guid) && v.status === BUNNY_VIDEO_STATUS.Finished).length
    const hourly = params.get('hourly') === 'true'
    const step = hourly ? 3_600_000 : DAY
    const perBucket = hourly ? 1 : 24
    const viewsChart: Record<string, number> = {}
    const watchTimeChart: Record<string, number> = {}
    for (let t = from; t < to + DAY; t += step) {
      const key = new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z')
      viewsChart[key] = videos * perBucket
      watchTimeChart[key] = videos * perBucket * FAKE_BUNNY_WATCH_SECONDS
    }
    const views = Object.values(viewsChart).reduce((a, b) => a + b, 0)
    const de = Math.floor(views / 3)
    const byCountry = (n: number) => (views ? { DE: n * de, US: n * (views - de) } : {})
    return json(res, 200, {
      countryViewCounts: byCountry(1),
      countryWatchTime: byCountry(FAKE_BUNNY_WATCH_SECONDS),
      engagementScore: guid && views ? 50 : -1,
      viewsChart,
      watchTimeChart,
    })
  }

  private schedule(fn: () => void, delay: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, delay)
    this.timers.add(timer)
  }

  private onUploaded(video: FakeVideo) {
    video.status = BUNNY_VIDEO_STATUS.Uploaded
    video.encodeProgress = 0
    void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Queued)
    if (!this.options.autoProcess) {
      return
    }
    const delay = this.options.processingDelayMs
    this.schedule(() => {
      if (!this.videos.has(video.guid) || video.status !== BUNNY_VIDEO_STATUS.Uploaded) {
        return
      }
      video.status = BUNNY_VIDEO_STATUS.Transcoding
      video.encodeProgress = 50
      void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Encoding)
      this.schedule(() => {
        if (!this.videos.has(video.guid) || video.status !== BUNNY_VIDEO_STATUS.Transcoding) {
          return
        }
        this.markReady(video)
        void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Finished)
      }, delay / 2)
    }, delay / 2)
  }

  private webhookPayload(video: FakeVideo, status?: number, overrides: Partial<BunnyWebhookPayload> = {}): BunnyWebhookPayload {
    const neutral: VideoStatus =
      video.status === BUNNY_VIDEO_STATUS.Finished
        ? 'ready'
        : video.status === BUNNY_VIDEO_STATUS.Error || video.status === BUNNY_VIDEO_STATUS.UploadFailed
          ? 'error'
          : video.status === BUNNY_VIDEO_STATUS.Created
            ? 'waiting'
            : video.status === BUNNY_VIDEO_STATUS.Uploaded
              ? 'queued'
              : 'processing'
    return {
      EventId: randomUUID(),
      IsLiveStreamWebhook: false,
      Status: status ?? NEUTRAL_TO_BUNNY_WEBHOOK_STATUS[neutral],
      Timestamp: bunnyNow(),
      VideoGuid: video.guid,
      VideoLibraryId: Number(this.libraryId),
      ...overrides,
    }
  }

  private async sendWebhook(video: FakeVideo, status: number) {
    if (!this.library.webhookUrl) {
      return
    }
    const payload = this.webhookPayload(video, status)
    this.sentWebhooks.push(payload)
    const body = JSON.stringify(payload)
    await fetch(this.library.webhookUrl, { body, headers: bunnyWebhookHeaders(this.library.webhookSecret, body), method: 'POST' }).catch(
      () => undefined,
    )
  }

  private publicVideo(video: FakeVideo): BunnyVideo {
    const { captionFiles: _c, upload: _u, ...rest } = video
    return rest
  }

  /** Checks the tus signature headers. Returns an HTTP status on failure. */
  private checkTusHeaders(req: IncomingMessage): FakeVideo | number {
    const signature = req.headers.authorizationsignature as string | undefined
    const expire = Number(req.headers.authorizationexpire)
    const videoId = req.headers.videoid as string | undefined
    const libraryId = req.headers.libraryid as string | undefined
    if (!signature || !videoId || !req.headers.authorizationexpire) {
      return 401
    }
    if (!libraryId || libraryId !== this.libraryId || !(expire >= Math.floor(Date.now() / 1000))) {
      return 400
    }
    const expected = tusUploadSignature({ apiKey: this.apiKey, expires: expire, libraryId, videoId })
    if (!hexEquals(signature, expected)) {
      return 401
    }
    return this.videos.get(videoId) ?? 404
  }

  /** Token authentication on the CDN. Returns the real path, or an HTTP status. */
  private checkCdn(url: URL): number | string {
    const directory = parseDirectoryToken(url.pathname)
    const path = directory?.path ?? url.pathname
    if (!this.library.tokenAuth) {
      return path
    }
    const params = new URLSearchParams([...(directory?.params ?? []), ...url.searchParams])
    return verifyCdnToken(this.cdnTokenKey, decodeURIComponent(path), params).ok ? path : 403
  }

  private async serveFixture(res: ServerResponse, file: string): Promise<void> {
    const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : file.endsWith('.m4s') ? 'video/iso.segment' : 'video/mp4'
    if (!this.options.hlsFixtureDir) {
      if (file === 'video.m3u8') {
        res.writeHead(200, { ...CORS, 'content-type': type })
        res.end('#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-ENDLIST\n')
        return
      }
      res.writeHead(404, CORS)
      res.end()
      return
    }
    try {
      const body = await readFile(nodePath.join(this.options.hlsFixtureDir, file))
      res.writeHead(200, { ...CORS, 'content-type': type })
      res.end(body)
    } catch {
      res.writeHead(404, CORS)
      res.end('Not Found')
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

    // ---- Test controls ----
    const assetControl = /^\/__fake\/assets\/([^/]+)\/status$/.exec(url.pathname)
    if (assetControl && method === 'POST') {
      const id = decodeURIComponent(assetControl[1]!)
      if (!this.videos.has(id)) {
        return json(res, 404, statusModel(404, 'Not Found'))
      }
      const body = JSON.parse((await readBody(req)).toString() || '{}') as { error?: { code: string; message: string }; status?: VideoStatus }
      if (!body.status || !(body.status in NEUTRAL_TO_BUNNY_WEBHOOK_STATUS)) {
        return json(res, 400, statusModel(400, 'status is required'))
      }
      this.setStatus(id, body.status, body.error)
      return json(res, 200, this.publicVideo(this.mustGet(id)))
    }
    if (url.pathname === '/__fake/library' && (method === 'POST' || method === 'GET')) {
      if (method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString() || '{}') as Partial<FakeBunnyLibrary>
        Object.assign(this.library, body)
      }
      return json(res, 200, this.library)
    }

    // ---- tus: POST /tusupload creates, HEAD/PATCH /tusupload/:videoId ----
    if (url.pathname === '/tusupload' && method === 'POST') {
      const checked = this.checkTusHeaders(req)
      if (typeof checked === 'number') {
        res.writeHead(checked, CORS)
        res.end(checked === 401 ? 'Unauthorized' : checked === 400 ? 'Bad Request' : 'Not Found')
        return
      }
      const length = Number(req.headers['upload-length'])
      const meta = decodeTusMetadata(req.headers['upload-metadata'] as string | undefined)
      if (!(length > 0) || typeof meta.title !== 'string' || !meta.title || typeof meta.filetype !== 'string') {
        res.writeHead(400, CORS)
        res.end('Upload-Length and the title and filetype metadata are required')
        return
      }
      checked.title = meta.title
      checked.upload = { length, offset: 0 }
      res.writeHead(201, { ...CORS, location: `${this.baseUrl}/tusupload/${checked.guid}`, 'tus-resumable': '1.0.0' })
      res.end()
      return
    }
    const tusMatch = /^\/tusupload\/([^/]+)$/.exec(url.pathname)
    if (tusMatch && (method === 'HEAD' || method === 'PATCH')) {
      const checked = this.checkTusHeaders(req)
      if (typeof checked === 'number' || checked.guid !== decodeURIComponent(tusMatch[1]!) || !checked.upload) {
        res.writeHead(typeof checked === 'number' ? checked : 404, CORS)
        res.end()
        return
      }
      const upload = checked.upload
      const headers = { ...CORS, 'tus-resumable': '1.0.0', 'upload-length': String(upload.length), 'upload-offset': String(upload.offset) }
      if (method === 'HEAD') {
        res.writeHead(200, { ...headers, 'cache-control': 'no-store' })
        res.end()
        return
      }
      const offset = Number(req.headers['upload-offset'])
      if (offset !== upload.offset) {
        res.writeHead(409, headers)
        res.end('offset mismatch')
        return
      }
      const chunk = await readBody(req)
      upload.offset = Math.min(offset + chunk.length, upload.length)
      checked.storageSize = upload.offset
      if (upload.offset >= upload.length && checked.status === BUNNY_VIDEO_STATUS.Created) {
        this.onUploaded(checked)
      }
      res.writeHead(204, { ...headers, 'upload-offset': String(upload.offset) })
      res.end()
      return
    }

    // ---- Embed player: /embed/:libraryId/:guid ----
    const embedMatch = /^\/embed\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (embedMatch && method === 'GET') {
      const video = embedMatch[1] === this.libraryId ? this.videos.get(decodeURIComponent(embedMatch[2]!)) : undefined
      if (!video) {
        res.writeHead(404, { 'content-type': 'text/html' })
        res.end('Video not found')
        return
      }
      if (this.library.tokenAuth) {
        const expires = Number(url.searchParams.get('expires'))
        const token = url.searchParams.get('token') ?? ''
        const expected = embedViewToken({ expires, tokenKey: this.embedTokenKey, videoId: video.guid })
        if (!(expires >= Math.floor(Date.now() / 1000)) || !hexEquals(token, expected)) {
          res.writeHead(403, { 'content-type': 'text/html' })
          res.end('Token authentication failed')
          return
        }
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font:14px sans-serif;display:grid;place-items:center;height:100vh"><div data-testid="fake-player" data-autoplay="${url.searchParams.get('autoplay') ?? ''}">Fake Bunny player: ${video.guid}</div></body></html>`,
      )
      return
    }

    // ---- CDN: /cdn/:guid/:file, optionally behind /bcdn_token=…/ ----
    if (url.pathname.startsWith('/cdn/') || url.pathname.startsWith('/bcdn_token=')) {
      const checked = this.checkCdn(url)
      if (typeof checked === 'number') {
        res.writeHead(checked, CORS)
        res.end('Forbidden')
        return
      }
      const match = /^\/cdn\/([^/]+)\/(.+)$/.exec(checked)
      const video = match ? this.videos.get(decodeURIComponent(match[1]!)) : undefined
      if (!match || !video || method !== 'GET') {
        res.writeHead(404, CORS)
        res.end('Not Found')
        return
      }
      const file = match[2]!
      const mp4 = /^play_(\d+)p\.mp4$/.exec(file)
      if (mp4) {
        const available = (video.availableResolutions ?? '').split(',').includes(`${mp4[1]}p`)
        res.writeHead(video.hasMP4Fallback && available ? 200 : 404, { ...CORS, 'content-type': 'video/mp4' })
        res.end()
        return
      }
      if (/^(thumbnail(_\w+)?\.jpg|preview\.(webp|gif)|seek\/_\d+\.jpg)$/.test(file)) {
        res.writeHead(200, { ...CORS, 'content-type': 'image/svg+xml' })
        res.end(IMAGE)
        return
      }
      const caption = /^captions\/([^/]+)\.vtt$/.exec(file)
      if (caption) {
        const content = video.captionFiles.get(decodeURIComponent(caption[1]!))
        res.writeHead(content ? 200 : 404, { ...CORS, 'content-type': 'text/vtt' })
        res.end(content ?? '')
        return
      }
      if (file === 'playlist.m3u8') {
        return this.serveFixture(res, 'video.m3u8')
      }
      if (/^[\w-]+\.(m3u8|m4s|mp4)$/.test(file)) {
        return this.serveFixture(res, file)
      }
      res.writeHead(404, CORS)
      res.end()
      return
    }

    // ---- Statistics (library-level path) ----
    if (url.pathname === `/library/${this.libraryId}/statistics` && method === 'GET') {
      if (req.headers.accesskey !== this.apiKey) {
        return json(res, 401, statusModel(401, 'Authorization has been denied for this request.'))
      }
      return this.statistics(res, url.searchParams)
    }

    // ---- Stream API ----
    const prefix = `/library/${this.libraryId}/videos`
    if (!url.pathname.startsWith(prefix)) {
      return json(res, 404, statusModel(404, 'Not Found'))
    }
    if (req.headers.accesskey !== this.apiKey) {
      return json(res, 401, statusModel(401, 'Authorization has been denied for this request.'))
    }
    const segments = url.pathname.slice(prefix.length).split('/').filter(Boolean).map(decodeURIComponent)
    const rawBody = await readBody(req)
    const isJson = (req.headers['content-type'] ?? '').includes('application/json')
    const body = (isJson && rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}) as Record<string, any>
    const [first, second, third] = segments

    if (!first && method === 'POST') {
      if (typeof body.title !== 'string' || !body.title) {
        return json(res, 400, statusModel(400, 'The Title field is required.'))
      }
      const video = this.newVideo(body.title, { collectionId: body.collectionId ?? null })
      return json(res, 200, this.publicVideo(video))
    }

    if (!first && method === 'GET') {
      let list = [...this.videos.values()]
      const search = url.searchParams.get('search')
      const collection = url.searchParams.get('collection')
      if (search) {
        list = list.filter((v) => v.title.toLowerCase().includes(search.toLowerCase()) || v.guid === search)
      }
      if (collection) {
        list = list.filter((v) => v.collectionId === collection)
      }
      list.sort((a, b) => (a.dateUploaded < b.dateUploaded ? 1 : a.dateUploaded > b.dateUploaded ? -1 : 0))
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1))
      const perPage = Math.min(Math.max(Number(url.searchParams.get('itemsPerPage') ?? 100), 1), this.options.maxItemsPerPage)
      return json(res, 200, {
        currentPage: page,
        items: list.slice((page - 1) * perPage, page * perPage).map((v) => this.publicVideo(v)),
        itemsPerPage: perPage,
        totalItems: list.length,
      })
    }

    if (first === 'fetch' && !second && method === 'POST') {
      if (typeof body.url !== 'string' || !/^https?:\/\//.test(body.url)) {
        return json(res, 400, statusModel(400, 'Invalid URL'))
      }
      const fallback = decodeURIComponent(new URL(body.url).pathname.split('/').pop() || '') || 'Fetched Video'
      const video = this.newVideo(typeof body.title === 'string' && body.title ? body.title : fallback, {
        collectionId: url.searchParams.get('collectionId'),
      })
      this.schedule(() => this.videos.has(video.guid) && this.onUploaded(video), 10)
      return json(res, 200, statusModel(200, 'OK'))
    }

    const video = first ? this.videos.get(first) : undefined
    if (!video) {
      return json(res, 404, statusModel(404, 'Video not found'))
    }

    if (!second) {
      if (method === 'GET') {
        return json(res, 200, this.publicVideo(video))
      }
      if (method === 'POST') {
        if (typeof body.title === 'string' && body.title) {
          video.title = body.title
        }
        if (Array.isArray(body.metaTags)) {
          video.metaTags = body.metaTags
        }
        if (typeof body.collectionId === 'string') {
          video.collectionId = body.collectionId || null
        }
        return json(res, 200, statusModel(200, 'OK'))
      }
      if (method === 'PUT') {
        // Unverified on Bunny whether a second PUT replaces the file; the fake only accepts the first.
        if (video.status !== BUNNY_VIDEO_STATUS.Created || !rawBody.length) {
          return json(res, 400, statusModel(400, 'The video has already been uploaded'))
        }
        video.storageSize = rawBody.length
        this.onUploaded(video)
        return json(res, 200, statusModel(200, 'OK'))
      }
      if (method === 'DELETE') {
        this.videos.delete(video.guid)
        void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.VideoDeleted)
        return json(res, 200, statusModel(200, 'OK'))
      }
    }

    if (second === 'heatmap' && !third && method === 'GET') {
      // Ten segments, fading from 100 at the start; nothing for unfinished videos or with heatmaps off.
      const on = this.library.heatmap && video.status === BUNNY_VIDEO_STATUS.Finished
      return json(res, 200, { heatmap: on ? Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i), 100 - i * 10])) : {} })
    }

    if (second === 'thumbnail' && method === 'POST') {
      const thumb = url.searchParams.get('thumbnailUrl')
      // Like Bunny: the chosen image is copied to a new, uniquely named file (so CDN caches never serve
      // a stale thumbnail), and the video points at it.
      const copy = () => `thumbnail_${randomBytes(4).toString('hex')}.jpg`
      if (thumb && /^thumbnail_\d\.jpg$/.test(thumb)) {
        video.thumbnailFileName = copy()
        video.thumbnailSource = thumb
        delete video.customThumbnailUrl
      } else if (thumb) {
        // Bunny fetches the image itself, so private and local hosts fail.
        let host = ''
        try {
          host = new URL(thumb).hostname
        } catch {
          return json(res, 400, statusModel(400, 'Invalid thumbnail URL'))
        }
        if (/^(localhost|127\.|10\.|192\.168\.|\[::1\])|\.local$/.test(host)) {
          return json(res, 400, statusModel(400, 'Failed to download the thumbnail image'))
        }
        video.customThumbnailUrl = thumb
        video.thumbnailFileName = copy()
        video.thumbnailSource = thumb
      }
      return json(res, 200, statusModel(200, 'OK'))
    }

    if (second === 'captions' && third) {
      if (method === 'POST') {
        const content = Buffer.from(String(body.captionsFile ?? ''), 'base64').toString('utf8')
        if (!/^(\uFEFF)?WEBVTT/.test(content) && !/^\d+\r?\n\d\d:/.test(content)) {
          return json(res, 400, statusModel(400, 'Invalid captions file'))
        }
        const caption: BunnyCaption = { label: body.label ?? third, srclang: third, version: 1 }
        video.captions = [...(video.captions ?? []).filter((c) => c.srclang !== third), caption]
        video.captionFiles.set(third, content)
        return json(res, 200, statusModel(200, 'OK'))
      }
      if (method === 'DELETE') {
        if (!(video.captions ?? []).some((c) => c.srclang === third)) {
          return json(res, 404, statusModel(404, 'Caption not found'))
        }
        video.captions = (video.captions ?? []).filter((c) => c.srclang !== third)
        video.captionFiles.delete(third)
        return json(res, 200, statusModel(200, 'OK'))
      }
    }

    if (second === 'transcribe' && !third && method === 'POST') {
      const languages = Array.isArray(body.targetLanguages) ? (body.targetLanguages as string[]) : []
      if (video.status !== BUNNY_VIDEO_STATUS.Finished) {
        return json(res, 400, statusModel(400, 'The video is not ready'))
      }
      this.schedule(() => {
        if (!this.videos.has(video.guid)) {
          return
        }
        for (const language of languages.length ? languages : ['en']) {
          const srclang = `${language}-auto`
          video.captions = [...(video.captions ?? []).filter((c) => c.srclang !== srclang), { label: `${language} (auto-generated)`, srclang, version: 1 }]
          video.captionFiles.set(srclang, `WEBVTT\n\n00:00.000 --> 00:01.000\n[${language}]\n`)
        }
        void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.CaptionsGenerated)
      }, this.options.processingDelayMs)
      return json(res, 200, statusModel(200, 'OK'))
    }

    return json(res, 404, statusModel(404, 'Not Found'))
  }
}

/** Starts a fake Bunny Stream server. Remember to `await fake.stop()`. */
export const startFakeBunnyStream = (options?: FakeBunnyStreamOptions): Promise<FakeBunnyStream> => new FakeBunnyStream(options).start()
