/**
 * Renders a Stream video from the virtual `playback` field (works for public videos, and for signed
 * videos when a `signingKey` is configured – the URLs then already contain a fresh token).
 */
import type { CFStreamPlayback } from 'payload-cf-stream'

export type StreamVideo = {
  playback?: CFStreamPlayback | null
  title?: null | string
}

export const VideoPlayer = ({ autoplay = false, video }: { autoplay?: boolean; video: StreamVideo }) => {
  const urls = video.playback?.urls
  if (!video.playback?.readyToStream || !urls) {
    // Still processing, or private and the reader may not receive a token.
    return <div style={{ aspectRatio: '16 / 9', background: '#111' }} />
  }
  const src = new URL(urls.iframe)
  src.searchParams.set('poster', urls.thumbnail)
  if (autoplay) {
    src.searchParams.set('autoplay', 'true')
    src.searchParams.set('muted', 'true')
  }
  return (
    <iframe
      allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
      allowFullScreen
      src={src.toString()}
      style={{ aspectRatio: '16 / 9', border: 0, width: '100%' }}
      title={video.title ?? 'Video'}
    />
  )
}

/** Native <video> with HLS: plays in Safari/iOS directly; use hls.js elsewhere (see comment). */
export const NativeHlsVideo = ({ video }: { video: StreamVideo }) => {
  const urls = video.playback?.urls
  if (!urls) {
    return null
  }
  // For Chrome/Firefox: `if (Hls.isSupported()) { const hls = new Hls(); hls.loadSource(urls.hls); hls.attachMedia(el) }`
  return <video controls playsInline poster={urls.thumbnail} src={urls.hls} style={{ width: '100%' }} />
}
