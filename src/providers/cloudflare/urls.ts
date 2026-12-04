/**
 * Builders for Cloudflare Stream delivery URLs.
 * Every builder accepts either a video uid or a signed token in place of the uid.
 * @see https://developers.cloudflare.com/stream/viewing-videos/
 */

export type ThumbnailOptions = {
  fit?: 'clip' | 'crop' | 'fill' | 'scale'
  height?: number
  /** e.g. "5s", "1m" – or a number of seconds */
  time?: number | string
  width?: number
}

export type AnimatedThumbnailOptions = {
  duration?: number | string
  fps?: number
} & ThumbnailOptions

export type IframeOptions = {
  autoplay?: boolean
  controls?: boolean
  defaultTextTrack?: string
  letterboxColor?: string
  loop?: boolean
  muted?: boolean
  poster?: string
  preload?: 'auto' | 'metadata' | 'none' | boolean
  primaryColor?: string
  startTime?: number | string
}

export type PlaybackUrls = {
  dash: string
  hls: string
  iframe: string
  thumbnail: string
  watch: string
}

/** Normalises a customer code or full customer subdomain into a base URL. */
export const streamBaseUrl = (customerCodeOrHost: string): string => {
  const value = customerCodeOrHost.trim().replace(/\/+$/, '')
  if (!value) {
    throw new Error('A Cloudflare Stream customer code is required to build playback URLs')
  }
  if (/^https?:\/\//.test(value)) {
    return value
  }
  if (value.includes('.')) {
    return `https://${value}`
  }
  return `https://customer-${value.replace(/^customer-/, '')}.cloudflarestream.com`
}

/** Extracts the customer code from any Stream delivery URL (e.g. `video.playback.hls`). */
export const extractCustomerCode = (url: null | string | undefined): null | string => {
  if (!url) {
    return null
  }
  const match = /customer-([a-z0-9]+)\.cloudflarestream\.com/i.exec(url)
  return match?.[1] ?? null
}

const formatTime = (time: number | string): string => (typeof time === 'number' ? `${time}s` : time)

const query = (params: Record<string, boolean | number | string | undefined>): string => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === false) {
      continue
    }
    search.set(key, value === true ? 'true' : String(value))
  }
  const str = search.toString()
  return str ? `?${str}` : ''
}

const assertId = (id: string): string => {
  if (!id || /[/?#\s]/.test(id)) {
    throw new Error(`Invalid Cloudflare Stream video id or token: "${id}"`)
  }
  return encodeURIComponent(id)
}

export const hlsUrl = (customerCode: string, id: string): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/manifest/video.m3u8`

export const dashUrl = (customerCode: string, id: string): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/manifest/video.mpd`

export const watchUrl = (customerCode: string, id: string): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/watch`

export const iframeUrl = (customerCode: string, id: string, options: IframeOptions = {}): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/iframe${query({
    autoplay: options.autoplay,
    controls: options.controls === false ? 'false' : undefined,
    defaultTextTrack: options.defaultTextTrack,
    letterboxColor: options.letterboxColor,
    loop: options.loop,
    muted: options.muted,
    poster: options.poster,
    preload: options.preload === undefined ? undefined : String(options.preload),
    primaryColor: options.primaryColor,
    startTime: options.startTime === undefined ? undefined : formatTime(options.startTime),
  })}`

export const thumbnailUrl = (customerCode: string, id: string, options: ThumbnailOptions = {}): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/thumbnails/thumbnail.jpg${query({
    fit: options.fit,
    height: options.height,
    time: options.time === undefined ? undefined : formatTime(options.time),
    width: options.width,
  })}`

export const animatedThumbnailUrl = (
  customerCode: string,
  id: string,
  options: AnimatedThumbnailOptions = {},
): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/thumbnails/thumbnail.gif${query({
    duration: options.duration === undefined ? undefined : formatTime(options.duration),
    fit: options.fit,
    fps: options.fps,
    height: options.height,
    time: options.time === undefined ? undefined : formatTime(options.time),
    width: options.width,
  })}`

export const downloadUrl = (
  customerCode: string,
  id: string,
  options: { filename?: string; type?: 'audio' | 'default' } = {},
): string => {
  const file = options.type === 'audio' ? 'audio.m4a' : 'default.mp4'
  return `${streamBaseUrl(customerCode)}/${assertId(id)}/downloads/${file}${query({
    filename: options.filename?.slice(0, 120),
  })}`
}

export const captionsVttUrl = (customerCode: string, id: string, language: string): string =>
  `${streamBaseUrl(customerCode)}/${assertId(id)}/captions/${encodeURIComponent(language)}`

/** Size and frame rate of animated posters: Cloudflare's GIFs are heavy, so keep them small. */
export const ANIMATED_POSTER_DEFAULTS = { fps: 8, height: 270 } as const

/**
 * The frame at `seconds` from a thumbnail URL (uid or signed token): Cloudflare renders any frame by
 * timecode, so this also works for signed videos.
 */
export const frameUrl = (thumbnail: string, seconds: number, size: { height?: number; width?: number } = {}): string => {
  const url = new URL(thumbnail)
  url.pathname = url.pathname.replace(/\/thumbnails\/[^/]*$/, '/thumbnails/thumbnail.jpg')
  url.searchParams.set('time', `${Math.max(0, Math.round(seconds * 100) / 100)}s`)
  if (size.height) {
    url.searchParams.set('height', String(size.height))
  }
  if (size.width) {
    url.searchParams.set('width', String(size.width))
  }
  return url.toString()
}

/** Builds the full set of playback URLs for a video uid (or signed token). */
export const buildPlaybackUrls = (
  customerCode: string,
  id: string,
  options: { iframe?: IframeOptions; thumbnail?: ThumbnailOptions } = {},
): PlaybackUrls => ({
  dash: dashUrl(customerCode, id),
  hls: hlsUrl(customerCode, id),
  iframe: iframeUrl(customerCode, id, options.iframe),
  thumbnail: thumbnailUrl(customerCode, id, options.thumbnail),
  watch: watchUrl(customerCode, id),
})
