import { randomBytes } from 'node:crypto'

import type {
  AssetPatch,
  CaptionTrack,
  DirectUpload,
  ImportInput,
  NeutralAsset,
  PlaybackOptions,
  PlaybackResult,
  PlaybackUrls,
  ProviderCapabilities,
  ProviderRef,
  ProviderWebhook,
  WebhookSetup,
  ServerUploadInput,
  StoredAsset,
  UploadInput,
  VideoProvider,
} from '../../core/provider.js'
import type { ProviderStats } from '../../core/stats.js'
import type { BunnyStreamOptions, ResolvedBunnyStreamOptions } from './options.js'
import type { BunnyVideo, BunnyWebhookPayload } from './types.js'

import { BunnyStreamClient, BunnyStreamError } from './client.js'
import { captionToNeutral, metaTag, mp4FallbackFile, toMetaTags, videoToAsset } from './mapping.js'
import { resolveBunnyOptions } from './options.js'
import { bunnyStatsParams, statisticsToNeutral } from './stats.js'
import { cdnToken, tusUploadSignature } from './signing.js'
import { buildStoryboardVtt } from '../../core/storyboard.js'
import { cdnFileUrl, embedUrl, hlsUrl, signedEmbedUrl, videoFileSigner } from './urls.js'
import { isBunnyWebhookPayload, parseBunnyDate, verifyBunnyWebhook } from './webhook.js'

export const BUNNY_CAPABILITIES: ProviderCapabilities = {
  adoptExisting: true,
  // Embedding is restricted per library (allowed referrers), not per video.
  allowedOrigins: false,
  captions: { generate: true, upload: true },
  dash: false,
  // MP4 fallback is a library setting (EnableMP4Fallback) that applies to new uploads.
  downloads: { managed: 'library', types: ['default'] },
  importFromUrl: true,
  progress: true,
  serverUpload: true,
  // Token authentication (embed and CDN) is a library setting.
  signedPlayback: 'library',
  // The poster position is applied when a video is created; Bunny has no API to move it afterwards.
  thumbnailTime: false,
  // Afterwards, editors choose one of Bunny's generated thumbnails, or an image.
  posterFrame: 'choices',
  // Bunny's own animated preview (preview.webp); its range can't be chosen.
  animatedPoster: 'preview',
  // Over Bunny's seek sprites (`storyboardVtt()`).
  storyboard: 'generated',
  // GET /library/{id}/statistics (1 year back) and each video's heatmap.
  stats: { granularities: ['day', 'hour'], historyDays: 365, library: true, metrics: ['countries', 'retention', 'views', 'watchTime'] },
  uploadProtocols: ['tus'],
  webhooks: true,
}

const LIST_PAGE_SIZE = 1000

/** Bunny generates five thumbnails per video (`thumbnail_1.jpg` … `thumbnail_5.jpg`). */
export const BUNNY_POSTER_CHOICES = 5

const posterChoiceFile = (choice: number): string => {
  if (!(Number.isInteger(choice) && choice >= 1 && choice <= BUNNY_POSTER_CHOICES)) {
    throw Object.assign(new Error(`Bunny poster choices are 1 to ${BUNNY_POSTER_CHOICES} (got ${choice})`), { status: 400 })
  }
  return `thumbnail_${choice}.jpg`
}
/** How long a requested transcription is listed as `processing` before Bunny reports the track. */
const PENDING_CAPTION_TTL_MS = 60 * 60 * 1000

const requireGuid = (ref: ProviderRef): string => {
  if (!ref.assetId) {
    throw new Error('[payload-video-streaming] bunny: this video has no Bunny Stream video id')
  }
  return ref.assetId
}

/** Bunny Stream as a video provider. Create it with `bunnyStream({ … })`. */
export class BunnyStreamProvider implements VideoProvider {
  readonly capabilities = BUNNY_CAPABILITIES
  readonly captions: NonNullable<VideoProvider['captions']>
  readonly client: BunnyStreamClient
  readonly id: string
  readonly label: string
  readonly options: ResolvedBunnyStreamOptions
  readonly stats: ProviderStats = {
    library: async (query) => statisticsToNeutral(await this.client.getStatistics(bunnyStatsParams(query)), query),
    video: async (ref, query) => {
      const guid = requireGuid(ref)
      // The heatmap is missing when the library has it off or there is too little data: no retention then.
      const [stats, heatmap] = await Promise.all([
        this.client.getStatistics({ ...bunnyStatsParams(query), videoGuid: guid }),
        this.client.getHeatmap(guid).catch(() => null),
      ])
      return statisticsToNeutral(stats, query, heatmap)
    },
  }
  readonly webhook?: ProviderWebhook
  readonly webhookSetup: WebhookSetup = {
    secret: 'BUNNY_STREAM_WEBHOOK_SECRET (`webhook.secret`)',
    secretLocation: "the video library's Read-Only API key (Stream → your library → API), which Bunny signs webhooks with",
    steps: [
      'In the bunny.net dashboard, open Stream → your library → API and set the Webhook URL to {url}.',
      "Set the library's Read-Only API key (same page) as BUNNY_STREAM_WEBHOOK_SECRET (or `webhook.secret`).",
    ],
  }
  /** Transcriptions requested from this process, by video and language, until Bunny lists the track. */
  private readonly pendingCaptions = new Map<string, Map<string, number>>()

  constructor(options: BunnyStreamOptions) {
    this.options = resolveBunnyOptions(options)
    this.id = this.options.id
    this.label = this.options.label
    this.client = new BunnyStreamClient({
      apiBaseUrl: this.options.apiBaseUrl,
      apiKey: this.options.apiKey,
      fetch: this.options.fetch,
      libraryId: this.options.libraryId,
    })

    this.captions = {
      generate: (ref, language) => this.generateCaption(requireGuid(ref), language),
      list: (ref) => this.listCaptions(requireGuid(ref)),
      remove: async (ref, language) => {
        const guid = requireGuid(ref)
        this.pendingCaptions.get(guid)?.delete(language.replace(/-auto$/i, ''))
        await this.client.deleteCaption(guid, language)
      },
      upload: async (ref, language, vtt) => {
        await this.client.addCaption(requireGuid(ref), language, vtt)
        return { generated: false, label: language, language, status: 'ready' }
      },
    }

    if (this.options.webhook.secret) {
      this.webhook = { handle: (input) => this.handleWebhook(input) }
    }
  }

  /** True when the library uses token authentication, i.e. a token key is configured. */
  /** Whether every video in the library is signed (`signedPlayback`, the library's token authentication). */
  get signsPlayback(): boolean {
    return this.options.signedPlayback
  }

  private asset(video: BunnyVideo): NeutralAsset {
    return videoToAsset(video, { signedPlayback: this.signsPlayback })
  }

  // ---------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------

  /** Creates a video, then stores meta tags (plugin `meta` and the creator) when there are any. */
  private async createVideo(input: Pick<UploadInput, 'creator' | 'meta' | 'thumbnailTime' | 'title'>): Promise<BunnyVideo> {
    const video = await this.client.createVideo({
      ...(this.options.collectionId ? { collectionId: this.options.collectionId } : {}),
      ...(typeof input.thumbnailTime === 'number' ? { thumbnailTime: Math.round(input.thumbnailTime * 1000) } : {}),
      title: input.title,
    })
    const metaTags = toMetaTags(input.meta, input.creator)
    if (metaTags.length) {
      try {
        await this.client.updateVideo(video.guid, { metaTags })
      } catch (err) {
        await this.client.deleteVideo(video.guid).catch(() => undefined)
        throw err
      }
      video.metaTags = metaTags
    }
    return video
  }

  /**
   * Creates the video, then signs a tus upload the browser sends straight to Bunny
   * (`AuthorizationSignature` = SHA256(libraryId + apiKey + expires + videoId)). The API key itself
   * never leaves the server.
   */
  async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
    const video = await this.createVideo(input)
    const expires = Math.floor(Date.now() / 1000) + this.options.upload.tusSignatureTtlSeconds
    const { libraryId } = this.options
    return {
      ...(this.options.upload.tusChunkSize ? { chunkSize: this.options.upload.tusChunkSize } : {}),
      endpoint: this.options.upload.tusEndpoint,
      headers: {
        AuthorizationExpire: String(expires),
        AuthorizationSignature: tusUploadSignature({ apiKey: this.options.apiKey, expires, libraryId, videoId: video.guid }),
        LibraryId: libraryId,
        VideoId: video.guid,
      },
      metadata: {
        title: input.title,
        ...(this.options.collectionId ? { collection: this.options.collectionId } : {}),
        ...(typeof input.thumbnailTime === 'number' ? { thumbnailTime: String(Math.round(input.thumbnailTime * 1000)) } : {}),
      },
      protocol: 'tus',
      ref: { assetId: video.guid },
    }
  }

  /**
   * Has Bunny fetch the video. Bunny documents no video id in the response, so when it doesn't send
   * one the video is found by a unique temporary title, which is then replaced by the real one.
   */
  async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
    const marker = `pvs-import-${randomBytes(8).toString('hex')}`
    const query = {
      ...(this.options.collectionId ? { collectionId: this.options.collectionId } : {}),
      ...(typeof input.thumbnailTime === 'number' ? { thumbnailTime: Math.round(input.thumbnailTime * 1000) } : {}),
    }
    const result = await this.client.fetchVideo({ title: marker, url: input.url }, query)
    let guid = result.guid
    if (!guid) {
      const found = await this.client.listVideos({ itemsPerPage: 100, orderBy: 'date', page: 1, search: marker })
      guid = (found.items ?? []).find((v) => v.title === marker)?.guid
    }
    if (!guid) {
      throw new BunnyStreamError('Bunny Stream accepted the import, but the new video could not be found', 502)
    }
    await this.client.updateVideo(guid, { metaTags: toMetaTags(input.meta, input.creator), title: input.title }).catch(async (err) => {
      await this.client.deleteVideo(guid).catch(() => undefined)
      throw err
    })
    const asset = this.asset(await this.client.getVideo(guid))
    // Bunny is fetching the file, so the video isn't waiting for an upload from us.
    return asset.status === 'waiting' ? { ...asset, status: 'queued' } : asset
  }

  async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
    const video = await this.createVideo(input)
    try {
      await this.client.uploadVideo(video.guid, input.file)
    } catch (err) {
      await this.client.deleteVideo(video.guid).catch(() => undefined)
      throw err
    }
    return this.asset(await this.client.getVideo(video.guid))
  }

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
    try {
      return this.asset(await this.client.getVideo(requireGuid(ref)))
    } catch (err) {
      if (err instanceof BunnyStreamError && err.isNotFound) {
        return null
      }
      throw err
    }
  }

  /** Pages through the library, newest first; the cursor is the next page number. */
  async listAssets({ creator, cursor }: { creator?: string; cursor?: string } = {}): Promise<{ assets: NeutralAsset[]; next?: string }> {
    const page = Math.max(1, Number.parseInt(cursor ?? '1', 10) || 1)
    const list = await this.client.listVideos({
      itemsPerPage: LIST_PAGE_SIZE,
      orderBy: 'date',
      page,
      ...(this.options.collectionId ? { collection: this.options.collectionId } : {}),
    })
    const items = list.items ?? []
    const perPage = list.itemsPerPage || LIST_PAGE_SIZE
    const total = list.totalItems ?? 0
    const next = items.length > 0 && page * perPage < total ? String(page + 1) : undefined
    const assets = items.filter((v) => !creator || metaTag(v.metaTags, 'creator') === creator).map((v) => this.asset(v))
    return { assets, next }
  }

  /** Pushes the title and meta tags. Signing, origins and the poster are library or creation settings. */
  async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
    const poster = patch.poster
    if (patch.title === undefined && patch.meta === undefined && !poster) {
      return null
    }
    const guid = requireGuid(ref)
    if (patch.title !== undefined || patch.meta !== undefined) {
      const current = await this.client.getVideo(guid)
      await this.client.updateVideo(guid, {
        ...(patch.meta !== undefined ? { metaTags: toMetaTags(patch.meta, metaTag(current.metaTags, 'creator') ?? undefined) } : {}),
        ...(patch.title ? { title: patch.title } : {}),
      })
    }
    if (poster) {
      // One of the generated thumbnails, or an image URL that Bunny fetches (it must be public).
      await this.client.setThumbnail(guid, 'choice' in poster ? posterChoiceFile(poster.choice) : poster.imageUrl)
    }
    return this.asset(await this.client.getVideo(guid))
  }

  posterChoices(asset: StoredAsset): string[] {
    const { cdnBaseUrl, playback } = this.options
    const cdnTokenKey = this.signsPlayback ? this.options.cdnTokenKey : undefined
    const expires = Math.floor(Date.now() / 1000) + 3600
    const sign = cdnTokenKey
      ? videoFileSigner(cdnBaseUrl, asset.assetId, { countries: playback.tokenCountries, expires, ignoreParams: playback.ignoreTokenParams, key: cdnTokenKey })
      : (file: string) => cdnFileUrl(cdnBaseUrl, asset.assetId, file)
    return Array.from({ length: BUNNY_POSTER_CHOICES }, (_, i) => sign(posterChoiceFile(i + 1)))
  }

  /** Tiles of the seek sprites, signed like the thumbnail. Layout: docs/providers/bunny.md. */
  storyboardVtt(asset: StoredAsset, thumbnailUrl: string): null | string {
    const v = (asset.providerData ?? {}) as Partial<BunnyVideo>
    const [duration, w, h] = [asset.duration || v.length, asset.width || v.width, asset.height || v.height]
    if (!duration) {
      return null
    }
    const tile = w && h ? Math.floor((300 * h) / w) : 168
    const step = duration < 10 ? 1 : 2
    const url = new URL(thumbnailUrl)
    const dir = url.pathname.replace(/[^/]*$/, 'seek/_')
    const frameAt = (seconds: number) => {
      const frame = Math.floor(seconds / step)
      url.pathname = `${dir}${Math.floor(frame / 36)}.jpg`
      return `${url.href}#xywh=${(frame % 6) * 300},${Math.floor((frame % 36) / 6) * tile},300,${tile}`
    }
    return buildStoryboardVtt(duration, frameAt, step)
  }

  async deleteAsset(ref: ProviderRef): Promise<void> {
    await this.client.deleteVideo(requireGuid(ref))
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /**
   * Playback URLs. Token authentication is library-wide, so whether URLs are signed follows the
   * configured keys (not the document): the embed URL gets a view token (`embedTokenKey`), the CDN
   * files a directory token (`cdnTokenKey`) that also covers HLS renditions and segments.
   */
  async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
    const { cdnBaseUrl, embedBaseUrl, libraryId, playback } = this.options
    const guid = asset.assetId
    const signed = this.signsPlayback
    // Keys sign only when the library's videos are signed (`signedPlayback`).
    const cdnTokenKey = signed ? this.options.cdnTokenKey : undefined
    const embedTokenKey = signed ? this.options.embedTokenKey : undefined
    if (signed && !options.sign) {
      return { signed: false, urls: null }
    }
    const video = (asset.providerData ?? null) as null | Partial<BunnyVideo>
    const thumbnailFile = video?.thumbnailFileName || 'thumbnail.jpg'
    const mp4File = video?.hasMP4Fallback ? mp4FallbackFile(video as BunnyVideo) : undefined
    const expires = Math.floor(Date.now() / 1000) + options.expiresIn
    const iframeOptions = { ...playback.iframe, ...(options.providerOptions?.iframe as object | undefined) }

    const iframe = embedTokenKey
      ? signedEmbedUrl({ embedBaseUrl, expires, libraryId, tokenKey: embedTokenKey, videoId: guid }, iframeOptions)
      : embedUrl(embedBaseUrl, libraryId, guid, iframeOptions)

    let urls: PlaybackUrls
    let token: string | undefined
    if (cdnTokenKey) {
      const sign = videoFileSigner(cdnBaseUrl, guid, { countries: playback.tokenCountries, expires, ignoreParams: playback.ignoreTokenParams, key: cdnTokenKey })
      urls = {
        animated: sign('preview.webp'),
        hls: sign('playlist.m3u8', { directory: true }),
        iframe,
        thumbnail: sign(thumbnailFile),
        ...(mp4File ? { downloadMp4: sign(mp4File) } : {}),
      }
      token = cdnToken(cdnTokenKey, '', {
        countriesAllowed: playback.tokenCountries,
        expires,
        ignoreParams: playback.ignoreTokenParams,
        tokenPath: new URL(cdnFileUrl(cdnBaseUrl, guid, '')).pathname,
      }).token
    } else {
      urls = {
        animated: cdnFileUrl(cdnBaseUrl, guid, 'preview.webp'),
        hls: hlsUrl(cdnBaseUrl, guid),
        iframe,
        thumbnail: cdnFileUrl(cdnBaseUrl, guid, thumbnailFile),
        ...(mp4File ? { downloadMp4: cdnFileUrl(cdnBaseUrl, guid, mp4File) } : {}),
      }
      token = embedTokenKey ? (new URL(iframe).searchParams.get('token') ?? undefined) : undefined
    }
    // The chosen thumbnail is Bunny's current thumbnail; animated posters are Bunny's own preview.
    const poster = asset.poster
    urls = { ...urls, poster: poster?.mode === 'image' ? poster.imageUrl : poster?.mode === 'animated' ? urls.animated : urls.thumbnail }
    return signed ? { expiresAt: new Date(expires * 1000).toISOString(), signed: true, token, urls } : { signed: false, urls }
  }

  // ---------------------------------------------------------------------------
  // Captions
  // ---------------------------------------------------------------------------

  private async listCaptions(guid: string): Promise<CaptionTrack[]> {
    const video = await this.client.getVideo(guid)
    const tracks = (video.captions ?? []).map(captionToNeutral).filter((c): c is CaptionTrack => c !== null)
    const pending = this.pendingCaptions.get(guid)
    if (pending) {
      const now = Date.now()
      for (const [language, requestedAt] of pending) {
        const done = tracks.some((t) => t.language.replace(/-auto$/i, '') === language && t.generated)
        if (done || now - requestedAt > PENDING_CAPTION_TTL_MS) {
          pending.delete(language)
        } else {
          tracks.push({ generated: true, label: `${language} (auto-generated)`, language: `${language}-auto`, status: 'processing' })
        }
      }
      if (!pending.size) {
        this.pendingCaptions.delete(guid)
      }
    }
    return tracks
  }

  /** Starts AI transcription (Bunny auto-detects the spoken language). The track appears as `<lang>-auto`. */
  private async generateCaption(guid: string, language: string): Promise<CaptionTrack> {
    const target = language.replace(/-auto$/i, '').split('-')[0]!.toLowerCase()
    if (!/^[a-z]{2}$/.test(target)) {
      // A request error (HTTP 400), not a provider failure.
      throw Object.assign(new Error(`Bunny transcribes into ISO 639-1 languages (two letters, e.g. "en"), not "${language}"`), { status: 400 })
    }
    await this.client.transcribe(guid, { targetLanguages: [target] })
    const pending = this.pendingCaptions.get(guid) ?? new Map<string, number>()
    pending.set(target, Date.now())
    this.pendingCaptions.set(guid, pending)
    return { generated: true, label: `${target} (auto-generated)`, language: `${target}-auto`, status: 'processing' }
  }

  // ---------------------------------------------------------------------------
  // Webhooks
  // ---------------------------------------------------------------------------

  /**
   * Verifies a notification and asks the core to re-fetch the video. Bunny's notifications carry only
   * a status code, so the current state is read from the API: that is robust to retries and to events
   * arriving out of order. Duplicates are dropped by `EventId`; very old events are rejected.
   */
  private async handleWebhook({ headers, rawBody }: { headers: Headers; rawBody: string }) {
    const verification = verifyBunnyWebhook({ headers, rawBody, secret: this.options.webhook.secret ?? '' })
    if (!verification.ok) {
      return { ok: false as const, reason: `invalid signature (${verification.reason})`, status: 401 as const }
    }
    let payload: unknown
    try {
      payload = JSON.parse(rawBody)
    } catch {
      return { ok: false as const, reason: 'Invalid JSON body', status: 400 as const }
    }
    if (!isBunnyWebhookPayload(payload)) {
      return { ok: false as const, reason: 'Webhook payload has no VideoGuid/Status', status: 400 as const }
    }
    const event = payload as BunnyWebhookPayload
    if (event.IsLiveStreamWebhook || String(event.VideoLibraryId) !== this.options.libraryId) {
      return { events: [], ok: true as const }
    }
    const tolerance = this.options.webhook.toleranceSeconds
    const at = parseBunnyDate(event.Timestamp)
    if (tolerance > 0 && at !== null && Date.now() - at > tolerance * 1000) {
      return { ok: false as const, reason: 'stale notification', status: 400 as const }
    }
    return { events: [{ ...(event.EventId ? { eventId: String(event.EventId) } : {}), ref: { assetId: event.VideoGuid } }], ok: true as const }
  }
}

/**
 * Bunny Stream as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [bunnyStream({ libraryId, apiKey, cdnHostname })] })
 * ```
 */
export const bunnyStream = (options: BunnyStreamOptions): BunnyStreamProvider => new BunnyStreamProvider(options)
