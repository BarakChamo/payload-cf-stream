import type {
  AssetPatch,
  AssetSettings,
  CaptionTrack,
  CaptionUploadContext,
  DirectUpload,
  Downloads,
  DownloadType,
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
  UploadResolution,
  VideoProvider,
} from '../../core/provider.js'
import type { MuxVideoOptions, ResolvedMuxVideoOptions } from './options.js'
import type { MuxAudience } from './signing.js'
import type { MuxAsset, MuxNewAssetSettings, MuxTrack, MuxUpdateAssetRequest, MuxWebhookEvent } from './types.js'
import type { MuxAnimatedOptions, MuxPlaybackTokens } from './urls.js'

import { MUX_CHUNK_MULTIPLE, MuxClient, MuxError } from './client.js'
import {
  currentPlaybackId,
  findStaticRendition,
  isSignedAsset,
  MUX_DOWNLOAD_RESOLUTIONS,
  muxAssetToNeutral,
  muxDownloadsToNeutral,
  muxTracksToAudio,
  muxOverlayInput,
  muxTracksToCaptions,
  muxUploadError,
  usesLegacyMp4Support,
} from './mapping.js'
import { resolveMuxOptions } from './options.js'
import { signMuxToken } from './signing.js'
import { createMuxStats, MUX_STATS_CAPABILITY } from './stats.js'
import { MUX_GENERATED_CAPTION_LANGUAGES } from './types.js'
import { buildMuxPlaybackUrls, muxFrameUrl, muxStaticRenditionUrl } from './urls.js'
import { MUX_SIGNATURE_HEADER, muxEventRef, verifyMuxWebhookSignature } from './webhook.js'

export const MUX_CAPABILITIES: ProviderCapabilities = {
  adoptExisting: true,
  allowedOrigins: false,
  // Mux names tracks and needs a language; the primary (uploaded) audio always stays the default.
  audioTracks: { language: true, rename: true, setDefault: false },
  captions: { generate: true, upload: true },
  dash: false,
  downloads: { managed: 'video', types: ['default', 'audio'] },
  importFromUrl: true,
  progress: true,
  serverUpload: true,
  // One setting for every video (`signedPlayback` option).
  signedPlayback: 'library',
  thumbnailTime: true,
  posterFrame: 'time',
  animatedPoster: 'clip',
  storyboard: 'native',
  // Mux Data: needs a token with Mux Data read access, and a Mux Data SDK in the player.
  stats: MUX_STATS_CAPABILITY,
  uploadProtocols: ['put-chunked'],
  // An overlay image input (`overlay_settings`) on every new asset; Mux has no reusable profiles.
  watermarks: 'overlay',
  webhooks: true,
}

const PKG = 'payload-video-streaming'
const LIST_PAGE_SIZE = 100
/** Mux limits: `passthrough` 255 characters, `meta.title` 512, `meta.creator_id` / `external_id` 128. */
const PASSTHROUGH_MAX = 255

const httpError = (status: number, message: string): Error => Object.assign(new Error(`[${PKG}] mux: ${message}`), { status })

const requireAssetId = (ref: ProviderRef): string => {
  if (!ref.assetId) {
    throw httpError(409, 'this video has no Mux asset yet (the upload has not finished)')
  }
  return ref.assetId
}

/**
 * Downloads are static renditions, which Mux doesn't allow on assets that still use the deprecated
 * `mp4_support` (e.g. adopted from an older integration). Switching is left to the owner: it deletes
 * the existing MP4s, whose URLs may be in use elsewhere.
 */
const assertStaticRenditions = (asset: MuxAsset): void => {
  if (usesLegacyMp4Support(asset)) {
    throw httpError(
      409,
      `this video's Mux asset (${asset.id}) makes its MP4s with Mux's deprecated \`mp4_support\` ("${asset.mp4_support}"), ` +
        'which Mux does not allow alongside the static renditions this plugin manages downloads with. ' +
        `To manage its downloads here, set \`mp4_support\` to \`none\` (PUT /video/v1/assets/${asset.id}/mp4-support with {"mp4_support":"none"}; ` +
        'this deletes its current MP4 files), then enable downloads again.',
    )
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const languageName = (language: string): string => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language
  } catch {
    return language
  }
}

/** The plugin's `meta` object, stored as JSON in the asset's `passthrough` (max 255 characters). */
export const metaToPassthrough = (meta: Record<string, unknown> | undefined): string | undefined => {
  if (!meta || !Object.keys(meta).length) {
    return undefined
  }
  const json = JSON.stringify(meta)
  if (json.length > PASSTHROUGH_MAX) {
    throw httpError(400, `\`meta\` is stored in the Mux asset's passthrough, which holds at most ${PASSTHROUGH_MAX} characters as JSON`)
  }
  return json
}

/** The Mux Video provider. Create it with `muxVideo({ … })`. */
export class MuxVideoProvider implements VideoProvider {
  readonly audioTracks: NonNullable<VideoProvider['audioTracks']>
  readonly capabilities = MUX_CAPABILITIES
  readonly captions: NonNullable<VideoProvider['captions']>
  readonly client: MuxClient
  readonly downloads: NonNullable<VideoProvider['downloads']>
  readonly id: string
  readonly label: string
  readonly options: ResolvedMuxVideoOptions
  readonly stats: NonNullable<VideoProvider['stats']>
  readonly webhook?: ProviderWebhook
  readonly webhookSetup: WebhookSetup = {
    secret: 'MUX_WEBHOOK_SECRET (`webhook.secret`)',
    secretLocation: "the webhook's signing secret in the Mux dashboard (Settings → Webhooks)",
    steps: [
      'In the Mux dashboard, open Settings → Webhooks and select the environment your access token belongs to.',
      'Create a webhook with the URL {url}.',
      "Copy the webhook's signing secret into MUX_WEBHOOK_SECRET (or `webhook.secret`).",
    ],
  }

  constructor(options: MuxVideoOptions) {
    this.options = resolveMuxOptions(options)
    this.id = this.options.id
    this.label = this.options.label
    this.client = new MuxClient({
      apiBaseUrl: this.options.apiBaseUrl,
      fetch: this.options.fetch,
      tokenId: this.options.tokenId,
      tokenSecret: this.options.tokenSecret,
    })

    this.stats = createMuxStats(this.client)

    this.captions = {
      generate: (ref, language) => this.generateCaption(ref, language),
      list: async (ref) => muxTracksToCaptions((await this.client.getAsset(requireAssetId(ref))).tracks),
      remove: async (ref, language) => {
        const asset = await this.client.getAsset(requireAssetId(ref))
        for (const track of this.textTracks(asset, language)) {
          await this.client.deleteTrack(asset.id, track.id)
        }
      },
      upload: (ref, language, vtt, context) => this.uploadCaption(ref, language, vtt, context),
    }

    this.audioTracks = {
      add: async (ref, { label, language, url }) => {
        if (!language) {
          throw httpError(400, 'Mux needs a language tag for audio tracks')
        }
        const track = await this.client.createTrack(requireAssetId(ref), { language_code: language, name: label, type: 'audio', url })
        return muxTracksToAudio([{ language_code: language, name: label, ...track, type: 'audio' }])[0]!
      },
      list: async (ref) => muxTracksToAudio((await this.client.getAsset(requireAssetId(ref))).tracks),
      remove: (ref, id) => this.client.deleteTrack(requireAssetId(ref), id),
      update: async (ref, id, { label }) =>
        muxTracksToAudio([{ ...(await this.client.updateTrack(requireAssetId(ref), id, { name: label })), type: 'audio' }])[0]!,
    }

    this.downloads = {
      create: (ref, type) => this.createDownload(ref, type),
      list: async (ref) => this.downloadsOf(await this.client.getAsset(requireAssetId(ref))),
      remove: async (ref, type) => {
        const asset = await this.client.getAsset(requireAssetId(ref))
        assertStaticRenditions(asset)
        const file = findStaticRendition(asset, type)
        if (file?.id) {
          await this.client.deleteStaticRendition(asset.id, file.id)
        }
      },
    }

    if (this.options.webhook.secret) {
      this.webhook = {
        handle: async ({ headers, rawBody }) => {
          const verification = verifyMuxWebhookSignature({
            header: headers.get(MUX_SIGNATURE_HEADER),
            rawBody,
            // Read on every call, so the secret can be rotated at runtime.
            secret: this.options.webhook.secret ?? '',
            toleranceSeconds: this.options.webhook.toleranceSeconds,
          })
          if (!verification.ok) {
            return { ok: false, reason: `invalid signature (${verification.reason})`, status: 401 }
          }
          let event: MuxWebhookEvent
          try {
            event = JSON.parse(rawBody) as MuxWebhookEvent
          } catch {
            return { ok: false, reason: 'Invalid JSON body', status: 400 }
          }
          if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
            return { ok: false, reason: 'Webhook payload has no type', status: 400 }
          }
          const ref = muxEventRef(event)
          // No `asset`: the core reads the current state, so duplicate or out-of-order deliveries are harmless.
          return { events: ref ? [{ eventId: typeof event.id === 'string' ? event.id : undefined, ref }] : [], ok: true }
        },
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------

  /** `new_asset_settings` / create-asset settings for the plugin's neutral settings. */
  private assetSettings(input: AssetSettings & { docId?: number | string }): MuxNewAssetSettings {
    const meta = {
      ...(input.title ? { title: input.title.slice(0, 512) } : {}),
      ...(input.creator ? { creator_id: input.creator.slice(0, 128) } : {}),
      ...(input.docId !== undefined ? { external_id: String(input.docId).slice(0, 128) } : {}),
    }
    const { upload } = this.options
    return {
      // Uploads have no video input: the file is the video, so the overlay is the only input.
      ...(input.watermark ? { inputs: [muxOverlayInput(input.watermark)] } : {}),
      ...(Object.keys(meta).length ? { meta } : {}),
      ...(upload.maxResolutionTier ? { max_resolution_tier: upload.maxResolutionTier } : {}),
      ...(metaToPassthrough(input.meta) ? { passthrough: metaToPassthrough(input.meta) } : {}),
      playback_policies: [input.signedPlayback ? 'signed' : 'public'],
      ...(upload.test ? { test: true } : {}),
      ...(upload.videoQuality ? { video_quality: upload.videoQuality } : {}),
    }
  }

  async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
    const upload = await this.client.createUpload({
      cors_origin: this.options.upload.corsOrigin ?? input.origin ?? '*',
      new_asset_settings: this.assetSettings(input),
      ...(this.options.upload.test ? { test: true } : {}),
      timeout: this.options.upload.timeoutSeconds,
    })
    if (!upload.url) {
      throw new MuxError('Mux did not return an upload URL', 502)
    }
    return {
      chunkMultiple: MUX_CHUNK_MULTIPLE,
      chunkSize: this.options.upload.chunkSize,
      protocol: 'put-chunked',
      ref: { uploadId: upload.id },
      url: upload.url,
    }
  }

  async importFromUrl(input: ImportInput): Promise<NeutralAsset> {
    const settings = this.assetSettings(input)
    // The video is the first input; a watermark follows it.
    const asset = await this.client.createAsset({ ...settings, inputs: [{ url: input.url }, ...(settings.inputs ?? [])] })
    return muxAssetToNeutral(asset)
  }

  /** Uploads through a direct upload (cors `*`), then waits for Mux to create the asset. */
  async uploadFile(input: ServerUploadInput): Promise<NeutralAsset> {
    const upload = await this.client.createUpload({
      cors_origin: this.options.upload.corsOrigin ?? '*',
      new_asset_settings: this.assetSettings(input),
      ...(this.options.upload.test ? { test: true } : {}),
      timeout: this.options.upload.timeoutSeconds,
    })
    const blob = input.file instanceof Blob ? input.file : new Blob([input.file as Uint8Array<ArrayBuffer>])
    await this.client.putFile(upload.url!, blob, this.options.upload.chunkSize)
    const deadline = Date.now() + this.options.upload.serverUploadTimeoutMs
    // Mux asks clients not to poll more than once a second.
    let delay = 1000
    for (;;) {
      const resolved = await this.resolveUpload(upload.id)
      if (resolved?.assetId) {
        return muxAssetToNeutral(await this.client.getAsset(resolved.assetId))
      }
      if (!resolved || resolved.error) {
        throw new MuxError(`Mux did not create an asset for upload ${upload.id}: ${resolved?.error?.message ?? 'upload not found'}`, 502)
      }
      if (Date.now() > deadline) {
        throw new MuxError(`Mux did not create an asset for upload ${upload.id} in time`, 504)
      }
      await sleep(delay)
      delay = Math.min(delay * 2, 2000)
    }
  }

  async resolveUpload(uploadId: string): Promise<null | UploadResolution> {
    let upload
    try {
      upload = await this.client.getUpload(uploadId)
    } catch (err) {
      if (err instanceof MuxError && err.isNotFound) {
        return null
      }
      throw err
    }
    if (upload.asset_id) {
      return { assetId: upload.asset_id, uploadId }
    }
    const error = muxUploadError(upload)
    return error ? { error, uploadId } : { uploadId }
  }

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
    try {
      return muxAssetToNeutral(await this.client.getAsset(requireAssetId(ref)))
    } catch (err) {
      if (err instanceof MuxError && err.isNotFound) {
        return null
      }
      throw err
    }
  }

  /** Pages through the environment's assets with Mux's cursor. `creator` matches `meta.creator_id`. */
  async listAssets({ creator, cursor }: { creator?: string; cursor?: string } = {}): Promise<{ assets: NeutralAsset[]; next?: string }> {
    const page = await this.client.listAssets({ cursor, limit: LIST_PAGE_SIZE })
    const assets = (page.data ?? []).filter((a) => !a.is_live && (!creator || a.meta?.creator_id === creator)).map(muxAssetToNeutral)
    return { assets, next: page.next_cursor || undefined }
  }

  async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
    const assetId = requireAssetId(ref)
    let asset = await this.client.getAsset(assetId)
    let changed = false
    const body: MuxUpdateAssetRequest = {}
    if (patch.title !== undefined || patch.meta !== undefined) {
      body.meta = { ...asset.meta, title: (patch.title ?? '').slice(0, 512) }
      const passthrough = metaToPassthrough(patch.meta)
      if (passthrough !== undefined || asset.passthrough) {
        body.passthrough = passthrough ?? ''
      }
    }
    // Mux only takes a poster time on a ready asset, below its duration (400 otherwise). Until it's
    // ready, the time is applied when the asset becomes ready (the core pushes it then).
    if (typeof patch.thumbnailTime === 'number' && asset.status === 'ready') {
      const duration = asset.duration
      body.thumbnail_time = duration ? Math.min(Math.max(0, patch.thumbnailTime), Math.max(0, duration - 0.1)) : Math.max(0, patch.thumbnailTime)
    }
    if (Object.keys(body).length) {
      asset = await this.client.updateAsset(assetId, body)
      changed = true
    }
    // `null` clears it: Mux then picks its default frame (`0` is a valid time, so clearing has its own endpoint).
    if (patch.thumbnailTime === null && typeof asset.thumbnail_time === 'number') {
      await this.client.deleteThumbnailTime(assetId)
      const { thumbnail_time: _cleared, ...rest } = asset
      asset = rest
      changed = true
    }
    if (patch.signedPlayback !== undefined && patch.signedPlayback !== isSignedAsset(asset)) {
      asset = await this.setPlaybackPolicy(asset, patch.signedPlayback ? 'signed' : 'public')
      changed = true
    }
    return changed ? muxAssetToNeutral(asset) : null
  }

  /**
   * Switches an asset between public and signed playback: adds a playback id with the new policy, then
   * deletes the ones with the old policy (Mux can't change a playback id's policy).
   */
  async setPlaybackPolicy(asset: MuxAsset, policy: 'public' | 'signed'): Promise<MuxAsset> {
    const ids = asset.playback_ids ?? []
    const keep = ids.find((p) => p.policy === policy) ?? (await this.client.createPlaybackId(asset.id, policy))
    const old = ids.filter((p) => p.policy !== policy && p.policy !== 'drm')
    for (const p of old) {
      await this.client.deletePlaybackId(asset.id, p.id).catch((err: unknown) => {
        if (!(err instanceof MuxError && err.isNotFound)) {
          throw err
        }
      })
    }
    return { ...asset, playback_ids: [...ids.filter((p) => p.policy === 'drm' || p.policy === policy), ...(ids.includes(keep) ? [] : [keep])] }
  }

  /** Deletes an asset, or cancels an upload that has no asset yet. */
  async deleteAsset(ref: ProviderRef): Promise<void> {
    if (ref.assetId) {
      await this.client.deleteAsset(ref.assetId)
      return
    }
    if (!ref.uploadId) {
      return
    }
    try {
      await this.client.cancelUpload(ref.uploadId)
    } catch (err) {
      if (err instanceof MuxError && err.isNotFound) {
        return
      }
      // The file may have arrived meanwhile: delete the asset it became.
      const upload = await this.client.getUpload(ref.uploadId).catch(() => null)
      if (upload?.asset_id) {
        await this.client.deleteAsset(upload.asset_id)
        return
      }
      throw err
    }
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /** Signs one token per audience for a signed playback id. Requires `signingKey`. */
  signTokens(playbackId: string, expiresIn: number, overrides: { animated?: MuxAnimatedOptions } = {}): MuxPlaybackTokens {
    const key = this.options.signingKey
    if (!key) {
      throw new Error(`[${PKG}] mux: signed playback needs a signing key (\`signingKey\`, or MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE)`)
    }
    const { animated, playbackRestrictionId, thumbnail } = this.options.playback
    const restriction = playbackRestrictionId ? { playback_restriction_id: playbackRestrictionId } : {}
    const sign = (type: MuxAudience, claims: Record<string, number | string | undefined> = {}) =>
      signMuxToken({
        claims: Object.fromEntries(Object.entries({ ...claims, ...restriction }).filter(([, v]) => v !== undefined)) as Record<string, number | string>,
        expiresIn,
        keyId: key.keyId,
        playbackId,
        privateKey: key.privateKey,
        type,
      })
    return {
      gif: sign('gif', overrides.animated ?? animated),
      storyboard: sign('storyboard'),
      thumbnail: sign('thumbnail', thumbnail),
      video: sign('video'),
    }
  }

  private async playbackIdFor(asset: StoredAsset, allowNetwork: boolean): Promise<null | string> {
    if (asset.playbackId) {
      return asset.playbackId
    }
    const stored = asset.providerData as MuxAsset | null | undefined
    const fromStored = stored?.playback_ids ? currentPlaybackId(stored) : null
    if (fromStored || !allowNetwork) {
      return fromStored
    }
    return currentPlaybackId(await this.client.getAsset(asset.assetId))
  }

  /**
   * Whether every video of this provider is signed (the `signedPlayback` option). Unset: the plugin's
   * `upload.signedPlayback` applies.
   */
  get signsPlayback(): boolean | undefined {
    return this.options.signedPlayback
  }

  frameUrl(thumbnailUrl: string, seconds: number, size?: { height?: number; width?: number }): string {
    return muxFrameUrl(thumbnailUrl, seconds, size)
  }

  async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
    const mp4 = asset.downloads?.mp4 === 'ready'
    // Assets on the deprecated `mp4_support` serve e.g. `capped-1080p.mp4` instead of `highest.mp4`.
    const stored = asset.providerData as MuxAsset | null | undefined
    const mp4File = mp4 && stored && usesLegacyMp4Support(stored) ? findStaticRendition(stored, 'default')?.name : undefined
    const poster = asset.poster
    // An animated poster is the editor's clip, as WebP (a fraction of the GIF's size).
    const clip: MuxAnimatedOptions | undefined =
      poster?.mode === 'animated'
        ? { ...this.options.playback.animated, end: poster.clip.start + poster.clip.duration, start: poster.clip.start }
        : undefined
    const base = {
      animated: clip ?? this.options.playback.animated,
      animatedFormat: clip ? ('webp' as const) : undefined,
      bases: this.options.delivery,
      mp4,
      mp4File,
      thumbnail: this.options.playback.thumbnail,
    }
    if (asset.signedPlayback && !(options.sign && this.options.signingKey)) {
      return { signed: false, urls: null }
    }
    const playbackId = await this.playbackIdFor(asset, options.allowNetwork)
    if (!playbackId) {
      return { signed: false, urls: null }
    }
    // Mux's player shows a custom poster (an animated clip or the editor's image) when given one.
    const withPoster = (urls: ReturnType<typeof buildMuxPlaybackUrls>, tokens?: MuxPlaybackTokens) => {
      const posterUrl = poster?.mode === 'image' ? poster.imageUrl : poster?.mode === 'animated' ? urls.animated : undefined
      const final = posterUrl ? buildMuxPlaybackUrls(playbackId, { ...base, poster: posterUrl, tokens }) : urls
      return { ...final, poster: posterUrl ?? final.thumbnail }
    }
    const envKey = this.options.data.envKey
    const data = envKey ? { muxDataEnvKey: envKey } : {}
    if (!asset.signedPlayback) {
      return { ...data, signed: false, urls: withPoster(buildMuxPlaybackUrls(playbackId, base)) }
    }
    const expiresAt = new Date((Math.floor(Date.now() / 1000) + options.expiresIn) * 1000).toISOString()
    const tokens = this.signTokens(playbackId, options.expiresIn, { animated: clip })
    return {
      ...data,
      expiresAt,
      signed: true,
      token: tokens.video,
      urls: withPoster(buildMuxPlaybackUrls(playbackId, { ...base, tokens }), tokens),
    }
  }

  // ---------------------------------------------------------------------------
  // Captions
  // ---------------------------------------------------------------------------

  private textTracks(asset: MuxAsset, language: string): MuxTrack[] {
    return (asset.tracks ?? []).filter((t) => t.type === 'text' && t.language_code === language && t.status !== 'deleted')
  }

  /** Adds a text track from a signed URL the plugin serves (Mux fetches captions by URL). Replaces the language's existing track. */
  private async uploadCaption(ref: ProviderRef, language: string, _vtt: Blob | string, context: CaptionUploadContext): Promise<CaptionTrack> {
    const asset = await this.client.getAsset(requireAssetId(ref))
    const url = await context.publicUrl()
    for (const track of this.textTracks(asset, language)) {
      await this.client.deleteTrack(asset.id, track.id)
    }
    const track = await this.client.createTrack(asset.id, {
      closed_captions: false,
      language_code: language,
      name: languageName(language),
      text_type: 'subtitles',
      type: 'text',
      url,
    })
    return muxTracksToCaptions([{ language_code: language, ...track, type: 'text' }])[0] ?? { language, status: 'processing' }
  }

  private async generateCaption(ref: ProviderRef, language: string): Promise<CaptionTrack> {
    if (!(MUX_GENERATED_CAPTION_LANGUAGES as readonly string[]).includes(language)) {
      throw httpError(400, `Mux generates captions in ${MUX_GENERATED_CAPTION_LANGUAGES.join(', ')} (got "${language}")`)
    }
    const asset = await this.client.getAsset(requireAssetId(ref))
    const audio = (asset.tracks ?? []).filter((t) => t.type === 'audio' && t.status !== 'deleted')
    const source = audio.find((t) => t.primary) ?? audio[0]
    if (!source) {
      throw httpError(400, 'Missing audio: the video has no audio track to generate captions from')
    }
    // Track names must be unique: generating again replaces the language's earlier generated track.
    for (const track of this.textTracks(asset, language).filter((t) => t.text_source?.startsWith('generated'))) {
      await this.client.deleteTrack(asset.id, track.id)
    }
    const name = `${language === 'auto' ? 'Captions' : languageName(language)} (auto-generated)`
    const created = await this.client.generateSubtitles(asset.id, source.id, [{ language_code: language, name }])
    const track = (created ?? []).find((t) => t.language_code === language) ?? created?.[0]
    return {
      generated: true,
      label: track?.name ?? name,
      language: track?.language_code ?? language,
      status: track?.status === 'ready' ? 'ready' : track?.status === 'errored' ? 'error' : 'processing',
    }
  }

  // ---------------------------------------------------------------------------
  // Downloads (static renditions)
  // ---------------------------------------------------------------------------

  private downloadsOf(asset: MuxAsset): Downloads {
    const publicId = isSignedAsset(asset) ? null : currentPlaybackId(asset)
    return muxDownloadsToNeutral(asset, (file) => (publicId ? muxStaticRenditionUrl(publicId, file, this.options.delivery.stream) : null))
  }

  private async createDownload(ref: ProviderRef, type: DownloadType): Promise<Downloads> {
    const assetId = requireAssetId(ref)
    const asset = await this.client.getAsset(assetId)
    assertStaticRenditions(asset)
    const existing = findStaticRendition(asset, type)
    if (existing?.id && (existing.status === 'errored' || existing.status === 'skipped')) {
      await this.client.deleteStaticRendition(assetId, existing.id)
    } else if (existing) {
      return this.downloadsOf(asset)
    }
    await this.client.createStaticRendition(assetId, MUX_DOWNLOAD_RESOLUTIONS[type])
    return this.downloadsOf(await this.client.getAsset(assetId))
  }
}

/**
 * Mux Video as a video provider:
 *
 * ```ts
 * videoPlugin({ providers: [muxVideo({ tokenId, tokenSecret })] })
 * ```
 */
export const muxVideo = (options: MuxVideoOptions): MuxVideoProvider => new MuxVideoProvider(options)
