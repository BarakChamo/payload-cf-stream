/**
 * Player-agnostic playback sources. Pure functions with no Payload, React or Next.js imports, so
 * they run anywhere: React Server Components, route handlers, the browser, or plain Node.
 */
import type { CFStreamPlayback } from '../types.js'

import { VIDEO_BLOCK_ASPECT_RATIOS } from './constants.js'

/** Everything a video player needs, as plain strings. Pass `hls` or `dash` to any compatible player. */
export type StreamSource = {
  /** Caption tracks published on Cloudflare (also embedded in the HLS/DASH manifests). */
  captions: { generated?: boolean; label: string; language: string }[]
  /** DASH manifest (`/manifest/video.mpd`), for Shaka Player, dash.js… */
  dash: string
  /** Duration in seconds, when known. */
  duration?: number
  /** ISO timestamp when the signed token in these URLs expires (private videos only). */
  expiresAt?: string
  /** HLS manifest (`/manifest/video.m3u8`), for hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer… */
  hls: string
  height?: number
  /** Payload document id, when known. */
  id?: number | string
  /** Cloudflare's iframe player. */
  iframe: string
  /** Poster image (the video's thumbnail). */
  poster: string
  /** False while Cloudflare is still processing the video. */
  ready: boolean
  /** True when the URLs carry a signed token (private video). */
  signed: boolean
  title?: string
  /** Cloudflare video uid. */
  uid: string
  /** Cloudflare's hosted watch page. */
  watch: string
  width?: number
}

/** Player settings, e.g. from a video block. Every player maps these to its own props. */
export type StreamPlayerOptions = {
  /** CSS aspect ratio such as `16 / 9`; `auto` uses the video's own dimensions. */
  aspectRatio?: string
  autoplay?: boolean
  controls?: boolean
  /** BCP 47 language tag of the caption track to show by default. */
  defaultTextTrack?: string
  loop?: boolean
  /** Start muted. Autoplay always plays muted, because browsers block unmuted autoplay. */
  muted?: boolean
  /** Override the poster image URL. */
  poster?: string
  preload?: 'auto' | 'metadata' | 'none'
  /** Start position in seconds. */
  startTime?: number
}

type VideoLike = {
  captions?: null | { generated?: boolean | null; label?: null | string; language?: null | string }[]
  duration?: null | number
  height?: null | number
  id?: number | string
  playback?: CFStreamPlayback | null
  title?: null | string
  width?: null | number
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const isPlayback = (value: unknown): value is CFStreamPlayback =>
  isObject(value) && typeof value.uid === 'string' && 'urls' in value && 'readyToStream' in value

/**
 * The id of a video relationship value: the id itself when the relationship isn't populated, or the
 * populated document's `id`.
 */
export const streamVideoId = (video: unknown): null | number | string => {
  if (typeof video === 'string' || typeof video === 'number') {
    return video
  }
  if (isObject(video) && (typeof video.id === 'string' || typeof video.id === 'number')) {
    return video.id
  }
  return null
}

/**
 * Turns a populated video document (or its `playback` field, or the `GET /:id/playback` response)
 * into a {@link StreamSource}. Returns null when there are no playback URLs: the relationship isn't
 * populated (query with `depth >= 1`), the video hasn't been uploaded, or it's private and this
 * reader didn't receive a token (fetch it in the browser with `useStreamSource`).
 */
export const getStreamSource = (video: unknown): null | StreamSource => {
  if (!isObject(video)) {
    return null
  }
  const doc = (isPlayback(video) ? { playback: video } : video) as VideoLike
  const playback = doc.playback
  if (!isPlayback(playback) || !playback.urls) {
    return null
  }
  const { urls } = playback
  return {
    captions: (doc.captions ?? [])
      .filter((c): c is { generated?: boolean | null; label?: null | string; language: string } => Boolean(c?.language))
      .map((c) => ({
        ...(typeof c.generated === 'boolean' ? { generated: c.generated } : {}),
        label: c.label || c.language,
        language: c.language,
      })),
    dash: urls.dash,
    ...(typeof doc.duration === 'number' && doc.duration > 0 ? { duration: doc.duration } : {}),
    ...(playback.expiresAt ? { expiresAt: playback.expiresAt } : {}),
    hls: urls.hls,
    ...(typeof doc.height === 'number' ? { height: doc.height } : {}),
    ...(doc.id !== undefined ? { id: doc.id } : {}),
    iframe: urls.iframe,
    poster: urls.thumbnail,
    ready: Boolean(playback.readyToStream),
    signed: Boolean(playback.signed),
    ...(doc.title ? { title: doc.title } : {}),
    uid: playback.uid,
    watch: urls.watch,
    ...(typeof doc.width === 'number' ? { width: doc.width } : {}),
  }
}

/** True when the source's signed token expires within `marginSeconds` (default 60). */
export const isStreamSourceExpired = (source: StreamSource, marginSeconds = 60, now = Date.now()): boolean =>
  Boolean(source.expiresAt) && Date.parse(source.expiresAt!) - marginSeconds * 1000 <= now

/** Cloudflare's iframe player URL with the given options applied (autoplay, muted, startTime…). */
export const streamIframeSrc = (source: StreamSource, options: StreamPlayerOptions = {}): string => {
  const url = new URL(source.iframe)
  const set = (key: string, value: string | undefined) => {
    if (value !== undefined) {
      url.searchParams.set(key, value)
    }
  }
  set('autoplay', options.autoplay ? 'true' : undefined)
  // Browsers block unmuted autoplay, so autoplay always plays muted.
  set('muted', options.muted || options.autoplay ? 'true' : undefined)
  set('loop', options.loop ? 'true' : undefined)
  set('controls', options.controls === false ? 'false' : undefined)
  set('startTime', options.startTime ? `${options.startTime}s` : undefined)
  set('preload', options.preload)
  set('defaultTextTrack', options.defaultTextTrack)
  set('poster', options.poster)
  return url.toString()
}

/** CSS `aspect-ratio` for a source: the option when set, else the video's dimensions, else 16 / 9. */
export const streamAspectRatio = (source: null | StreamSource, options: StreamPlayerOptions = {}): string => {
  if (options.aspectRatio && options.aspectRatio !== 'auto') {
    return options.aspectRatio
  }
  if (source?.width && source.height) {
    return `${source.width} / ${source.height}`
  }
  return '16 / 9'
}

/** Reads the player settings stored on a video block (see `cfStreamVideoBlock`). */
export const blockPlayerOptions = (block: unknown): StreamPlayerOptions => {
  if (!isObject(block)) {
    return {}
  }
  const bool = (key: string) => (typeof block[key] === 'boolean' ? (block[key] as boolean) : undefined)
  const options: StreamPlayerOptions = {}
  const assign = <K extends keyof StreamPlayerOptions>(key: K, value: StreamPlayerOptions[K] | undefined) => {
    if (value !== undefined) {
      options[key] = value
    }
  }
  assign('autoplay', bool('autoplay'))
  assign('muted', bool('muted'))
  assign('loop', bool('loop'))
  assign('controls', bool('controls'))
  assign('startTime', typeof block.startTime === 'number' && block.startTime > 0 ? block.startTime : undefined)
  const ratio = block.aspectRatio
  assign(
    'aspectRatio',
    typeof ratio === 'string' && ratio
      ? ((VIDEO_BLOCK_ASPECT_RATIOS as Record<string, string>)[ratio] ?? ratio)
      : undefined,
  )
  assign('defaultTextTrack', typeof block.defaultTextTrack === 'string' && block.defaultTextTrack ? block.defaultTextTrack : undefined)
  assign(
    'preload',
    block.preload === 'auto' || block.preload === 'metadata' || block.preload === 'none' ? block.preload : undefined,
  )
  return options
}
