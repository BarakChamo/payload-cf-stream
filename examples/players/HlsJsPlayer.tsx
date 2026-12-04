'use client'

/**
 * Any player is just a component that receives `{ source, options, title }`. This one uses hls.js
 * (`npm install hls.js`) and falls back to native HLS in Safari and on iOS.
 *
 *   <Video video={post.heroVideo} player={HlsJsPlayer} />
 *   <VideoBlock block={block} player={HlsJsPlayer} />
 *   videoJSXConverters({ player: HlsJsPlayer })
 */
import type { VideoPlayerProps } from 'payload-video-streaming/react'

import { useEffect, useRef } from 'react'

import { StoryboardSeekBar } from './StoryboardSeekBar.js'

export const HlsJsPlayer = ({ className, options, source, title }: VideoPlayerProps) => {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = ref.current
    if (!video) {
      return
    }
    let hls: import('hls.js').default | undefined
    let cancelled = false
    const playNatively = () => {
      // Safari and iOS without Media Source Extensions play HLS themselves.
      video.src = source.hls
      if (options.startTime) {
        video.addEventListener('loadedmetadata', () => (video.currentTime = options.startTime!), { once: true })
      }
    }
    // Prefer hls.js wherever Media Source Extensions exist: recent Chrome also answers yes to
    // canPlayType(HLS), but hls.js gives the same adaptive playback and captions in every browser.
    if (!('MediaSource' in window || 'ManagedMediaSource' in window)) {
      playNatively()
      return
    }
    // Load hls.js only in the browser, only when this player renders.
    void import('hls.js').then(({ default: Hls }) => {
      if (cancelled) {
        return
      }
      if (!Hls.isSupported()) {
        playNatively()
        return
      }
      hls = new Hls({ startPosition: options.startTime ?? -1 })
      hls.loadSource(source.hls)
      hls.attachMedia(video)
    })
    return () => {
      cancelled = true
      hls?.destroy()
    }
  }, [options.startTime, source.hls])

  return (
    <div>
    <video
      aria-label={title}
      autoPlay={options.autoplay}
      className={className}
      controls={options.controls !== false}
      data-player="hls.js"
      loop={options.loop}
      // Browsers only autoplay muted videos.
      muted={options.muted || options.autoplay}
      playsInline
      poster={options.poster ?? source.poster}
      preload={options.preload}
      ref={ref}
      style={{ aspectRatio: source.width && source.height ? `${source.width} / ${source.height}` : '16 / 9', background: '#000', width: '100%' }}
    />
    {/* Seek previews, when the video has a storyboard and the player shows controls. */}
    {source.storyboard && options.controls !== false ? <StoryboardSeekBar storyboard={source.storyboard} video={ref} /> : null}
    </div>
  )
}
