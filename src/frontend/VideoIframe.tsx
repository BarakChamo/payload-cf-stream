import type { CSSProperties, ReactNode } from 'react'

import type { VideoPlayerOptions, VideoSource } from './source.js'

import { videoAspectRatio, videoIframeSrc } from './source.js'

/** Props every player component receives: pass any component with this shape as `player`. */
export type VideoPlayerProps = {
  className?: string
  options: VideoPlayerOptions
  source: VideoSource
  /** Accessible name for the player (the video's title, or "Video"). */
  title: string
}

/**
 * A player component, e.g. `({ source, options }) => <MediaPlayer src={source.hls} autoPlay={options.autoplay} />`.
 * When videos may need to be fetched in the browser (unpopulated relationships, or private videos
 * without a signing key) and you render from a Server Component, make it a Client Component.
 */
export type VideoPlayerComponent = (props: VideoPlayerProps) => ReactNode

const frame: CSSProperties = { border: 0, height: '100%', inset: 0, position: 'absolute', width: '100%' }

/** Wraps a player in a box with the video's aspect ratio. */
export const VideoFrame = ({
  children,
  className,
  options,
  source,
}: {
  children?: ReactNode
  className?: string
  options?: VideoPlayerOptions
  source: null | VideoSource
}) => (
  <div
    className={className}
    data-video-frame=""
    style={{ aspectRatio: videoAspectRatio(source, options), background: '#000', position: 'relative', width: '100%' }}
  >
    {children}
  </div>
)

/**
 * The provider's iframe player – the default player. No client-side JavaScript; works in Server
 * Components. The provider handles adaptive bitrate, captions, audio tracks and accessibility.
 */
export const VideoIframe = ({ className, options = {}, source, title }: VideoPlayerProps) => (
  <VideoFrame className={className} options={options} source={source}>
    <iframe
      allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen"
      allowFullScreen
      loading="lazy"
      src={videoIframeSrc(source, options)}
      style={frame}
      title={title}
    />
  </VideoFrame>
)

/** Shown while a video is processing or its source is loading. */
export const VideoPlaceholder = ({
  className,
  label,
  options,
  source,
}: {
  className?: string
  label: string
  options?: VideoPlayerOptions
  source: null | VideoSource
}) => (
  <VideoFrame className={className} options={options} source={source}>
    <div
      aria-live="polite"
      data-video-placeholder=""
      role="status"
      style={{
        ...frame,
        alignItems: 'center',
        backgroundImage: source?.ready === false ? undefined : source ? `url("${source.poster}")` : undefined,
        backgroundPosition: 'center',
        backgroundSize: 'cover',
        color: '#eee',
        display: 'flex',
        font: '14px system-ui, sans-serif',
        justifyContent: 'center',
      }}
    >
      {label}
    </div>
  </VideoFrame>
)
