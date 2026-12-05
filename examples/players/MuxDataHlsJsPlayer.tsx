// mux-embed ships its types without pointing to them in package.json; this reference loads them.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../../node_modules/mux-embed/dist/types/mux-embed.d.ts" />
'use client'

/**
 * The hls.js player with Mux Data (`npm install hls.js mux-embed`): plays are reported to Mux Data,
 * so they show up in the plugin's viewing stats for Mux videos (`getVideo(payload).stats()`, the admin
 * panel). Set the Mux provider's `data.envKey` (MUX_DATA_ENV_KEY) or pass `envKey` to report plays
 * of other providers' videos to your Mux Data environment.
 *
 *   <Video video={post.heroVideo} player={MuxDataHlsJsPlayer} />
 */
import type { VideoPlayerProps } from 'payload-video-streaming/react'

import mux from 'mux-embed'
import { monitorMuxData } from 'payload-video-streaming/react'
import { useEffect, useRef } from 'react'

export const MuxDataHlsJsPlayer = ({ className, options, source, title }: VideoPlayerProps) => {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = ref.current
    if (!video) {
      return
    }
    const playerInitTime = mux.utils.now()
    let hls: import('hls.js').default | undefined
    let stopMonitoring = () => {}
    let cancelled = false
    if (!('MediaSource' in window || 'ManagedMediaSource' in window)) {
      // Safari and iOS without Media Source Extensions play HLS themselves.
      video.src = source.hls
      stopMonitoring = monitorMuxData(mux, video, source, { playerInitTime })
      return () => stopMonitoring()
    }
    void import('hls.js').then(({ default: Hls }) => {
      if (cancelled) {
        return
      }
      hls = new Hls({ startPosition: options.startTime ?? -1 })
      hls.loadSource(source.hls)
      hls.attachMedia(video)
      stopMonitoring = monitorMuxData(mux, video, source, { Hls, hls, playerInitTime })
    })
    return () => {
      cancelled = true
      stopMonitoring()
      hls?.destroy()
    }
  }, [options.startTime, source])

  return (
    <video
      aria-label={title}
      autoPlay={options.autoplay}
      className={className}
      controls={options.controls !== false}
      data-player="hls.js+mux-data"
      loop={options.loop}
      muted={options.muted || options.autoplay}
      playsInline
      poster={options.poster ?? source.poster}
      preload={options.preload}
      ref={ref}
      style={{ aspectRatio: source.width && source.height ? `${source.width} / ${source.height}` : '16 / 9', background: '#000', width: '100%' }}
    />
  )
}
