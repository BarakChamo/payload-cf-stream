'use client'

/**
 * Any player is just a component that receives `{ source, options, title }`. This one uses hls.js
 * (`npm install hls.js`) and falls back to native HLS in Safari and on iOS.
 *
 *   <StreamVideo video={post.heroVideo} player={HlsJsPlayer} />
 *   <VideoBlock block={block} player={HlsJsPlayer} />
 *   cfStreamJSXConverters({ player: HlsJsPlayer })
 */
import type { StreamPlayerProps } from 'payload-cf-stream/react'

import { useEffect, useRef } from 'react'

export const HlsJsPlayer = ({ className, options, source, title }: StreamPlayerProps) => {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = ref.current
    if (!video) {
      return
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = source.hls // Safari / iOS play HLS natively
      return
    }
    let hls: import('hls.js').default | undefined
    let cancelled = false
    // Load hls.js only in the browser, only when this player renders.
    void import('hls.js').then(({ default: Hls }) => {
      if (cancelled || !Hls.isSupported()) {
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
  )
}
