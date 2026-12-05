import type { MuxSigningKeyInput } from './signing.js'
import type { MuxAnimatedOptions, MuxDeliveryBaseUrls, MuxThumbnailOptions } from './urls.js'

import { MUX_CHUNK_MULTIPLE } from './client.js'
import { MUX_DELIVERY_BASE_URLS } from './urls.js'

/** Default chunk size for browser uploads: 16 MiB (a multiple of Mux's 256 KiB). */
export const MUX_DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024

export type MuxVideoOptions = {
  /** Defaults to `https://api.mux.com`. Override for tests or proxies. */
  apiBaseUrl?: string
  /**
   * Mux Data for players you bring yourself (hls.js, Video.js…, with `mux-embed`). The environment key
   * is a public, browser-side key (Mux dashboard → Settings → Environments): it is added to each Mux
   * video's playback data as `muxDataEnvKey`, and `monitorMuxData()` passes it to `mux-embed`. Not
   * needed for the Mux Player iframe the plugin embeds, which reports to Mux Data by itself.
   * Env: `MUX_DATA_ENV_KEY`.
   */
  data?: { envKey?: string }
  /**
   * Delivery hosts, e.g. for a Mux custom domain (`{ stream: 'https://stream.example.com', image:
   * 'https://image.example.com' }`) or a fake. Default: `stream.mux.com`, `image.mux.com`, `player.mux.com`.
   */
  delivery?: Partial<MuxDeliveryBaseUrls>
  /** Custom fetch (mainly for tests). */
  fetch?: typeof fetch
  /** Provider id stored on documents. Default `mux`. Set it when you configure two environments. */
  id?: string
  /** Admin label. Default `Mux`. */
  label?: string
  /** Playback URL defaults. */
  playback?: {
    /** Animated preview options (in the URL for public videos, in the `g` token for signed ones). */
    animated?: MuxAnimatedOptions
    /** A playback restriction (allowed referrers / user agents) added to every signed token. */
    playbackRestrictionId?: string
    /** Poster options (in the URL for public videos, in the `t` token for signed ones). */
    thumbnail?: MuxThumbnailOptions
  }
  /**
   * Signed playback for every video this provider stores (Mux playback policy `signed`): their URLs
   * only play with a token, which readers get when `access.playback` allows. Requires `signingKey`.
   * Switching it replaces a video's playback ID, so old URLs stop working. Videos created under another
   * setting are updated when they next sync (or all at once with `getVideo(payload).applySigning()`).
   * Default false. Env: `MUX_SIGNED_PLAYBACK`.
   */
  signedPlayback?: boolean
  /**
   * Signing key for signed playback (`POST /system/v1/signing-keys`): its id and the base64 private key
   * Mux returned. Without it, signed videos get no playback URLs (Mux has no API that mints tokens).
   */
  signingKey?: MuxSigningKeyInput
  /** Access token id (`MUX_TOKEN_ID`), with Mux Video read + write permission. */
  tokenId: string
  /** Access token secret (`MUX_TOKEN_SECRET`). */
  tokenSecret: string
  /** Upload defaults. */
  upload?: {
    /** Browser upload chunk size in bytes, rounded down to a multiple of 256 KiB. Default 16 MiB. */
    chunkSize?: number
    /**
     * `cors_origin` of direct uploads. Default: the origin of the browser that asked for the upload
     * (from the request's `Origin` header), else `*`.
     */
    corsOrigin?: string
    /** Highest resolution Mux stores. Default: Mux's (1080p). */
    maxResolutionTier?: '1080p' | '1440p' | '2160p'
    /** How long to wait for Mux to create the asset after a server-side upload, in ms. Default 60000. */
    serverUploadTimeoutMs?: number
    /** Create test assets (watermarked, deleted after 24h, free). Default false. */
    test?: boolean
    /** Seconds an unused upload URL stays valid. Default 3600 (Mux's default). */
    timeoutSeconds?: number
    /** Mux video quality. Default: Mux's (`basic` or the environment default). */
    videoQuality?: 'basic' | 'plus' | 'premium'
  }
  /** Webhook verification. Without a secret the provider's webhook endpoint is disabled. */
  webhook?: {
    /** The signing secret of the webhook in the Mux dashboard (`MUX_WEBHOOK_SECRET`). */
    secret?: string
    /** Max clock skew in seconds. Default 300. */
    toleranceSeconds?: number
  }
}

export type ResolvedMuxVideoOptions = {
  apiBaseUrl?: string
  data: { envKey?: string }
  delivery: MuxDeliveryBaseUrls
  fetch?: typeof fetch
  id: string
  label: string
  playback: { animated?: MuxAnimatedOptions; playbackRestrictionId?: string; thumbnail?: MuxThumbnailOptions }
  signedPlayback?: boolean
  signingKey?: MuxSigningKeyInput
  tokenId: string
  tokenSecret: string
  upload: {
    chunkSize: number
    corsOrigin?: string
    maxResolutionTier?: '1080p' | '1440p' | '2160p'
    serverUploadTimeoutMs: number
    test: boolean
    timeoutSeconds: number
    videoQuality?: 'basic' | 'plus' | 'premium'
  }
  webhook: { secret?: string; toleranceSeconds: number }
}

const fail = (message: string): never => {
  throw new Error(`[payload-video-streaming] muxVideo: ${message}`)
}

/** Rounds a chunk size down to Mux's 256 KiB multiple (at least one multiple). */
export const normalizeMuxChunkSize = (size: number = MUX_DEFAULT_CHUNK_SIZE): number =>
  Math.max(MUX_CHUNK_MULTIPLE, Math.floor(size / MUX_CHUNK_MULTIPLE) * MUX_CHUNK_MULTIPLE)

const checkUrl = (key: string, value: string | undefined) => {
  if (value) {
    try {
      new URL(value)
    } catch {
      fail(`\`${key}\` must be an absolute URL`)
    }
  }
}

/** Validates Mux options and fills defaults. Throws descriptive errors for misconfiguration. */
export const resolveMuxOptions = (options: MuxVideoOptions): ResolvedMuxVideoOptions => {
  if (!options || typeof options !== 'object') {
    fail('options are required')
  }
  if (!options.tokenId) {
    fail('`tokenId` is required (MUX_TOKEN_ID: an access token with Mux Video read and write permission).')
  }
  if (!options.tokenSecret) {
    fail('`tokenSecret` is required (MUX_TOKEN_SECRET).')
  }
  if (options.signedPlayback && !options.signingKey) {
    fail('`signedPlayback` needs a `signingKey` (MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE): Mux has no API that mints tokens, so signed videos would not play.')
  }
  if (options.signingKey) {
    if (!options.signingKey.keyId) {
      fail('`signingKey.keyId` is required (MUX_SIGNING_KEY_ID)')
    }
    if (!options.signingKey.privateKey) {
      fail('`signingKey.privateKey` is required (MUX_SIGNING_KEY_PRIVATE)')
    }
  }
  checkUrl('apiBaseUrl', options.apiBaseUrl)
  for (const [key, value] of Object.entries(options.delivery ?? {})) {
    checkUrl(`delivery.${key}`, value)
  }
  const timeoutSeconds = options.upload?.timeoutSeconds ?? 3600
  // Mux accepts 60 s to 7 days.
  if (!(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 60 && timeoutSeconds <= 604_800)) {
    fail('`upload.timeoutSeconds` must be a whole number of seconds between 60 and 604800')
  }
  const chunkSize = options.upload?.chunkSize
  if (chunkSize !== undefined && !(chunkSize > 0)) {
    fail('`upload.chunkSize` must be a positive number of bytes')
  }
  const trim = (url: string | undefined) => url?.trim().replace(/\/+$/, '') || undefined
  return {
    apiBaseUrl: trim(options.apiBaseUrl),
    data: { envKey: options.data?.envKey?.trim() || undefined },
    delivery: {
      image: trim(options.delivery?.image) ?? MUX_DELIVERY_BASE_URLS.image,
      player: trim(options.delivery?.player) ?? MUX_DELIVERY_BASE_URLS.player,
      stream: trim(options.delivery?.stream) ?? MUX_DELIVERY_BASE_URLS.stream,
    },
    fetch: options.fetch,
    id: options.id ?? 'mux',
    label: options.label ?? 'Mux',
    playback: {
      animated: options.playback?.animated,
      playbackRestrictionId: options.playback?.playbackRestrictionId || undefined,
      thumbnail: options.playback?.thumbnail,
    },
    signedPlayback: options.signedPlayback,
    signingKey: options.signingKey,
    tokenId: options.tokenId,
    tokenSecret: options.tokenSecret,
    upload: {
      chunkSize: normalizeMuxChunkSize(chunkSize),
      corsOrigin: options.upload?.corsOrigin || undefined,
      maxResolutionTier: options.upload?.maxResolutionTier,
      serverUploadTimeoutMs: options.upload?.serverUploadTimeoutMs ?? 60_000,
      test: Boolean(options.upload?.test),
      timeoutSeconds,
      videoQuality: options.upload?.videoQuality,
    },
    webhook: {
      secret: options.webhook?.secret || undefined,
      toleranceSeconds: options.webhook?.toleranceSeconds ?? 300,
    },
  }
}
