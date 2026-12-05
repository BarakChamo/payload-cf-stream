import type {
  AssetPatch,
  DirectUpload,
  Downloads,
  ImportInput,
  NeutralAsset,
  PlaybackOptions,
  PlaybackResult,
  ProviderCapabilities,
  ProviderRef,
  ProviderWebhook,
  WebhookSetup,
  ServerUploadInput,
  StoredAsset,
  UploadInput,
  VideoProvider,
  WatermarkInput,
} from '../../core/provider.js'
import type { ProviderStats } from '../../core/stats.js'
import type { CloudflareStreamOptions, ResolvedCloudflareStreamOptions } from './options.js'
import type { StreamAccessRule, StreamVideo, StreamVideoSettings } from './types.js'

import { CLOUDFLARE_GENERATED_CAPTION_LANGUAGES } from './types.js'

import { CLOUDFLARE_STATS_CAPABILITY, StreamAnalytics } from './analytics.js'
import { CloudflareStreamError, hasCustomMeta, StreamClient } from './client.js'
import { audioTrackToNeutral, captionToNeutral, downloadsToNeutral, secondsToPct, videoToAsset, watermarkSettings } from './mapping.js'
import { MAX_TOKEN_TTL_SECONDS, resolveCloudflareOptions } from './options.js'
import { signStreamToken } from './signing.js'
import {
  animatedThumbnailUrl,
  ANIMATED_POSTER_DEFAULTS,
  buildPlaybackUrls,
  downloadUrl,
  extractCustomerCode,
  frameUrl,
} from './urls.js'
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from './webhook.js'

export const CLOUDFLARE_CAPABILITIES: ProviderCapabilities = {
  adoptExisting: true,
  allowedOrigins: true,
  audioTracks: { language: false, rename: true, setDefault: true },
  captions: { generate: true, upload: true },
  dash: true,
  downloads: { managed: 'video', types: ['default', 'audio'] },
  importFromUrl: true,
  progress: true,
  serverUpload: true,
  // One setting for every video (`signedPlayback` option).
  signedPlayback: 'library',
  thumbnailTime: true,
  posterFrame: 'time',
  animatedPoster: 'clip',
  storyboard: 'generated',
  // Minutes delivered and countries, from the GraphQL Analytics API (see analytics.ts).
  stats: CLOUDFLARE_STATS_CAPABILITY,
  uploadProtocols: ['post', 'tus'],
  // Watermark profiles (`/stream/watermarks`), applied to new videos by uid.
  watermarks: 'profiles',
  webhooks: true,
}

const LIST_PAGE_SIZE = 1000

const isoSeconds = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

const requireAssetId = (ref: ProviderRef): string => {
  if (!ref.assetId) {
    throw new Error('[payload-video-streaming] cloudflare: this video has no Cloudflare uid')
  }
  return ref.assetId
}

/** The Cloudflare Stream provider. Create it with `cloudflareStream({ … })`. */
export class CloudflareStreamProvider implements VideoProvider {
  readonly audioTracks: NonNullable<VideoProvider['audioTracks']>
  readonly capabilities = CLOUDFLARE_CAPABILITIES
  readonly captions: NonNullable<VideoProvider['captions']>
  readonly client: StreamClient
  readonly downloads: NonNullable<VideoProvider['downloads']>
  readonly id: string
  readonly label: string
  readonly maxTokenTtlSeconds = MAX_TOKEN_TTL_SECONDS
  readonly options: ResolvedCloudflareStreamOptions
  readonly stats: ProviderStats
  readonly watermarks: NonNullable<VideoProvider['watermarks']>
  readonly webhook?: ProviderWebhook
  readonly webhookSetup: WebhookSetup = {
    apiRegistration: true,
    secret: 'CLOUDFLARE_STREAM_WEBHOOK_SECRET (`webhook.secret`)',
    secretLocation: 'the `secret` Cloudflare returned when the webhook URL was registered; registering again issues a new one',
    steps: [
      'Register the URL through the API: `npx payload-video-streaming webhooks --url <your site> --register cloudflare`. It prints the secret.',
      'Or call `PUT /accounts/<account id>/stream/webhook` with `{ "notificationUrl": "{url}" }` and keep the returned `result.secret`.',
      'Each Cloudflare account has one webhook URL: registering replaces the previous one.',
      'Set the secret as CLOUDFLARE_STREAM_WEBHOOK_SECRET (or `webhook.secret`).',
    ],
  }
  private customerCode?: string

  constructor(options: CloudflareStreamOptions) {
    this.options = resolveCloudflareOptions(options)
    this.id = this.options.id
    this.label = this.options.label
    this.customerCode = this.options.customerCode
    this.client = new StreamClient({
      accountId: this.options.accountId,
      apiBaseUrl: this.options.apiBaseUrl,
      apiToken: this.options.apiToken,
      fetch: this.options.fetch,
    })

    const analytics = new StreamAnalytics({
      accountId: this.options.accountId,
      fetch: this.options.fetch,
      token: this.options.analyticsToken ?? this.options.apiToken,
      // The GraphQL endpoint lives next to the REST API: https://api.cloudflare.com/client/v4/graphql.
      url: `${this.client.apiBaseUrl}/graphql`,
    })
    this.stats = {
      library: (query) => analytics.stats(query),
      video: (ref, query) => analytics.stats(query, ref.assetId),
    }

    this.captions = {
      generate: async (ref, language) => {
        if (!(CLOUDFLARE_GENERATED_CAPTION_LANGUAGES as readonly string[]).includes(language)) {
          throw new CloudflareStreamError(`Cloudflare generates captions in ${CLOUDFLARE_GENERATED_CAPTION_LANGUAGES.join(', ')} (got "${language}")`, 400)
        }
        return captionToNeutral(await this.client.generateCaption(requireAssetId(ref), language))
      },
      list: async (ref) => (await this.client.listCaptions(requireAssetId(ref))).map(captionToNeutral),
      remove: async (ref, language) => this.client.deleteCaption(requireAssetId(ref), language),
      upload: async (ref, language, vtt) => captionToNeutral(await this.client.uploadCaption(requireAssetId(ref), language, vtt)),
    }

    this.audioTracks = {
      add: async (ref, { label, url }) => audioTrackToNeutral(await this.client.copyAudioTrack(requireAssetId(ref), { label, url })),
      list: async (ref) => (await this.client.listAudioTracks(requireAssetId(ref))).map(audioTrackToNeutral),
      remove: (ref, id) => this.client.deleteAudioTrack(requireAssetId(ref), id),
      update: async (ref, id, patch) => audioTrackToNeutral(await this.client.updateAudioTrack(requireAssetId(ref), id, patch)),
    }

    this.downloads = {
      create: async (ref, type) => this.listDownloads(ref, downloadsToNeutral(await this.client.createDownload(requireAssetId(ref), type))),
      list: (ref) => this.listDownloads(ref),
      remove: async (ref, type) => this.client.deleteDownload(requireAssetId(ref), type),
    }

    this.watermarks = {
      createProfile: async (spec) => (await this.client.createWatermark(spec.imageUrl, watermarkSettings(spec))).uid,
      deleteProfile: async (id) => void (await this.client.deleteWatermark(id)),
    }

    if (this.options.webhook.secret) {
      this.webhook = {
        handle: async ({ headers, rawBody }) => {
          const verification = verifyWebhookSignature({
            header: headers.get(WEBHOOK_SIGNATURE_HEADER),
            rawBody,
            // Read on every call, so the secret can be rotated at runtime.
            secret: this.options.webhook.secret ?? '',
            toleranceSeconds: this.options.webhook.toleranceSeconds,
          })
          if (!verification.ok) {
            return { ok: false, reason: `invalid signature (${verification.reason})`, status: 401 }
          }
          let payload: unknown
          try {
            payload = JSON.parse(rawBody)
          } catch {
            return { ok: false, reason: 'Invalid JSON body', status: 400 }
          }
          const video = payload as null | Partial<StreamVideo>
          if (!video || typeof video !== 'object' || typeof video.uid !== 'string') {
            return { ok: false, reason: 'Webhook payload has no uid', status: 400 }
          }
          this.learnCustomerCode(video)
          return { events: [{ asset: videoToAsset(video as StreamVideo), ref: { assetId: video.uid } }], ok: true }
        },
      }
    }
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
    const code = extractCustomerCode(v.playback?.hls) ?? extractCustomerCode(v.preview) ?? extractCustomerCode(v.thumbnail)
    if (code) {
      this.customerCode = code
    }
  }

  /** Resolves the customer code: options → cache → stored payload → Cloudflare API lookup. */
  async getCustomerCode(hint?: null | Pick<StoredAsset, 'assetId' | 'providerData'>): Promise<string> {
    if (this.options.deliveryBaseUrl) {
      return this.options.deliveryBaseUrl
    }
    if (this.customerCode) {
      return this.customerCode
    }
    this.learnCustomerCode(hint?.providerData)
    if (this.customerCode) {
      return this.customerCode
    }
    if (hint?.assetId) {
      this.learnCustomerCode(await this.client.getVideo(hint.assetId))
    }
    if (!this.customerCode) {
      const [first] = await this.client.listVideos({ limit: 1 })
      this.learnCustomerCode(first)
    }
    if (!this.customerCode) {
      throw new Error(
        '[payload-video-streaming] Could not determine your Cloudflare Stream customer code. Set the `customerCode` option of cloudflareStream().',
      )
    }
    return this.customerCode
  }

  private asset(video: StreamVideo): NeutralAsset {
    this.learnCustomerCode(video)
    return videoToAsset(video)
  }

  // ---------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------

  private scheduledDeletion(): string | undefined {
    const days = this.options.upload.scheduledDeletionDays
    return days ? isoSeconds(new Date(Date.now() + days * 86_400_000)) : undefined
  }

  /** The watermark profile for a new video: the chosen one, none (`null`), or `upload.watermarkUID`. */
  private watermarkUid(watermark: null | undefined | WatermarkInput): string | undefined {
    if (watermark === null) {
      return undefined
    }
    if (watermark && !watermark.profileId) {
      throw new CloudflareStreamError('cloudflare: the watermark has no Cloudflare profile yet', 400)
    }
    return watermark?.profileId ?? this.options.upload.watermarkUID
  }

  private allowedOrigins(requested: string[] | undefined): string[] | undefined {
    const origins = requested ?? this.options.upload.allowedOrigins
    return origins.length ? origins : undefined
  }

  async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
    const { upload } = this.options
    const maxDurationSeconds = Math.min(input.maxDurationSeconds ?? upload.maxDurationSeconds, upload.maxDurationSeconds)
    const expiry = isoSeconds(new Date(Date.now() + upload.expiryMinutes * 60_000))
    const allowedOrigins = this.allowedOrigins(input.allowedOrigins)
    const watermarkUID = this.watermarkUid(input.watermark)
    if (input.size > upload.directUploadMaxBytes) {
      const tus = await this.client.createTusUpload({
        allowedOrigins,
        creator: input.creator,
        expiry,
        maxDurationSeconds,
        name: input.title,
        requireSignedURLs: input.signedPlayback,
        scheduledDeletion: this.scheduledDeletion(),
        uploadLength: input.size,
        watermarkUID,
      })
      // tus metadata carries only the name; other meta is set on the (still empty) video right away.
      const meta = { ...input.meta, name: input.title }
      if (hasCustomMeta(meta)) {
        await this.client.updateVideo(tus.uid, { meta }).catch(async (err: unknown) => {
          await this.client.deleteVideo(tus.uid).catch(() => undefined)
          throw err
        })
      }
      return { chunkSize: upload.tusChunkSize, protocol: 'tus', ref: { assetId: tus.uid }, uploadUrl: tus.location }
    }
    const direct = await this.client.createDirectUpload({
      allowedOrigins,
      creator: input.creator,
      expiry,
      maxDurationSeconds,
      meta: { ...input.meta, name: input.title },
      requireSignedURLs: input.signedPlayback,
      scheduledDeletion: this.scheduledDeletion(),
      ...(watermarkUID ? { watermark: { uid: watermarkUID } } : {}),
    })
    // Cloudflare renames the video after the uploaded file, so the file carries the title.
    return { fileName: input.title, protocol: 'post', ref: { assetId: direct.uid }, url: direct.uploadURL }
  }

  async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
    const watermarkUID = this.watermarkUid(input.watermark)
    const video = await this.client.uploadFromUrl({
      allowedOrigins: this.allowedOrigins(input.allowedOrigins),
      creator: input.creator,
      meta: { ...input.meta, name: input.title },
      requireSignedURLs: input.signedPlayback,
      scheduledDeletion: this.scheduledDeletion(),
      input: input.url,
      ...(watermarkUID ? { watermark: { uid: watermarkUID } } : {}),
    })
    return this.asset(video)
  }

  async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
    const { upload } = this.options
    const watermarkUID = this.watermarkUid(input.watermark)
    // Every setting is sent when the upload is created (see StreamClient.uploadFile).
    const video = await this.client.uploadFile(input.file, {
      allowedOrigins: this.allowedOrigins(input.allowedOrigins),
      chunkSize: upload.tusChunkSize,
      creator: input.creator,
      expiry: isoSeconds(new Date(Date.now() + upload.expiryMinutes * 60_000)),
      filename: input.filename,
      maxDurationSeconds: upload.maxDurationSeconds,
      meta: { ...input.meta, name: input.title },
      requireSignedURLs: input.signedPlayback,
      scheduledDeletion: this.scheduledDeletion(),
      ...(watermarkUID ? { watermark: { uid: watermarkUID } } : {}),
    })
    return this.asset(video)
  }

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
    try {
      return this.asset(await this.client.getVideo(requireAssetId(ref)))
    } catch (err) {
      if (err instanceof CloudflareStreamError && err.isNotFound) {
        return null
      }
      throw err
    }
  }

  /** Pages through the account's videos, newest first, using each page's last `created` as the cursor. */
  async listAssets({ creator, cursor }: { creator?: string; cursor?: string } = {}): Promise<{ assets: NeutralAsset[]; next?: string }> {
    const page = await this.client.listVideos({ before: cursor, creator, limit: LIST_PAGE_SIZE })
    const last = page.at(-1)?.created
    const next = page.length >= LIST_PAGE_SIZE && last && last !== cursor ? last : undefined
    return { assets: page.map((video) => this.asset(video)), next }
  }

  async updateAsset(ref: ProviderRef, patch: AssetPatch, context: { duration?: null | number } = {}): Promise<NeutralAsset | null> {
    const uid = requireAssetId(ref)
    const settings: StreamVideoSettings = {}
    if (patch.signedPlayback !== undefined) {
      settings.requireSignedURLs = patch.signedPlayback
    }
    if (patch.allowedOrigins !== undefined) {
      settings.allowedOrigins = patch.allowedOrigins
    }
    if (patch.thumbnailTime === null) {
      // Cleared: Cloudflare's default poster is the first frame (`thumbnailTimestampPct` 0).
      settings.thumbnailTimestampPct = 0
    } else if (patch.thumbnailTime !== undefined) {
      // Cloudflare stores the poster position as a fraction of the duration.
      let duration = context.duration
      if (!duration || duration <= 0) {
        const video = await this.client.getVideo(uid)
        duration = typeof video.duration === 'number' ? video.duration : null
      }
      const pct = secondsToPct(patch.thumbnailTime, duration)
      if (pct !== null) {
        settings.thumbnailTimestampPct = pct
      }
    }
    if (patch.title !== undefined || patch.meta !== undefined) {
      settings.meta = { ...patch.meta, name: patch.title }
    }
    if (!Object.keys(settings).length) {
      return null
    }
    return this.asset(await this.client.updateVideo(uid, settings))
  }

  async deleteAsset(ref: ProviderRef): Promise<void> {
    if (!ref.assetId) {
      // Cloudflare uploads are assets from the start: an upload id alone refers to nothing here.
      return
    }
    await this.client.deleteVideo(ref.assetId)
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /** Creates a signed playback token (self-signed when a signing key is configured, else via the /token API). */
  async signToken(
    uid: string,
    opts: { accessRules?: StreamAccessRule[]; downloadable?: boolean; expiresIn?: number } = {},
  ): Promise<{ expiresAt: string; token: string }> {
    const expiresIn = Math.min(opts.expiresIn ?? 3600, MAX_TOKEN_TTL_SECONDS)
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
    const token = await this.client.createToken(uid, { accessRules, downloadable: opts.downloadable, exp: now + expiresIn })
    return { expiresAt, token }
  }

  /**
   * Whether every video of this provider is signed (the `signedPlayback` option). Unset: the plugin's
   * `upload.signedPlayback` applies.
   */
  get signsPlayback(): boolean | undefined {
    return this.options.signedPlayback
  }

  frameUrl(thumbnailUrl: string, seconds: number, size?: { height?: number; width?: number }): string {
    return frameUrl(thumbnailUrl, seconds, size)
  }

  /**
   * The playback URLs for a uid or signed token, with the editor's poster: an animated clip (GIF) or
   * an image, also passed to Cloudflare's player as `poster`. Still frames come from Cloudflare's own
   * `thumbnailTimestampPct`, so the default thumbnail already shows the chosen frame.
   */
  private urlsFor(code: string, id: string, poster: StoredAsset['poster']) {
    const clip = poster?.mode === 'animated' ? poster.clip : { duration: 3, start: 0 }
    const animated = animatedThumbnailUrl(code, id, { ...ANIMATED_POSTER_DEFAULTS, duration: clip.duration, time: clip.start })
    const posterUrl = poster?.mode === 'image' ? poster.imageUrl : poster?.mode === 'animated' ? animated : undefined
    const urls = buildPlaybackUrls(code, id, {
      iframe: posterUrl ? { ...this.options.playback.iframe, poster: posterUrl } : this.options.playback.iframe,
      thumbnail: this.options.playback.thumbnail,
    })
    return { ...urls, animated, poster: posterUrl ?? urls.thumbnail }
  }

  async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
    const code = await this.getCustomerCode(asset)
    const mp4Ready = asset.downloads?.mp4 === 'ready'

    if (!asset.signedPlayback) {
      const urls = this.urlsFor(code, asset.assetId, asset.poster)
      return { signed: false, urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, asset.assetId) } : {}) } }
    }
    const canSign = options.sign && (options.allowNetwork || Boolean(this.options.signingKey))
    if (!canSign) {
      return { signed: false, urls: null }
    }
    const { expiresAt, token } = await this.signToken(asset.assetId, {
      accessRules: options.providerOptions?.accessRules as StreamAccessRule[] | undefined,
      downloadable: options.downloadable ?? mp4Ready,
      expiresIn: options.expiresIn,
    })
    const urls = this.urlsFor(code, token, asset.poster)
    return { expiresAt, signed: true, token, urls: { ...urls, ...(mp4Ready ? { downloadMp4: downloadUrl(code, token) } : {}) } }
  }

  // ---------------------------------------------------------------------------
  // Downloads
  // ---------------------------------------------------------------------------

  /** The full download state; `created` (a POST response, which only has the new type) is merged in. */
  private async listDownloads(ref: ProviderRef, created?: Downloads): Promise<Downloads> {
    const uid = requireAssetId(ref)
    if (created) {
      const current = await this.client.getDownloads(uid).catch(() => ({}))
      return { ...downloadsToNeutral(current), ...created }
    }
    return downloadsToNeutral(await this.client.getDownloads(uid))
  }
}

/**
 * Cloudflare Stream as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [cloudflareStream({ accountId, apiToken })] })
 * ```
 */
export const cloudflareStream = (options: CloudflareStreamOptions): CloudflareStreamProvider => new CloudflareStreamProvider(options)
