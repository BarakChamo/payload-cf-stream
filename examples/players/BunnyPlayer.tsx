'use client'

/**
 * Bunny Stream's own player (the iframe at player.mediadelivery.net), controlled from your page with
 * player.js (`npm install player.js`), which Bunny's player implements: play, pause, seek, mute and
 * events such as `play`, `ended` and `timeupdate`. Checked against a real Bunny library.
 *
 *   <Video video={post.heroVideo} player={BunnyPlayer} />
 *
 * To react to playback, wrap it in your own Client Component:
 *
 *   const TrackedPlayer = (props: VideoPlayerProps) => (
 *     <BunnyPlayer {...props} onReady={(player) => player.on('ended', () => track('video_complete'))} />
 *   )
 *
 * You don't need this component to *show* Bunny's player: leaving `player` out renders the same
 * iframe with the editor's options (autoplay, muted, loop, start time, captions) and no JavaScript.
 * Use it when the page needs to drive the player or listen to it. Videos from other providers
 * fall back to their own iframe player.
 */
import type { Player } from 'player.js'

import { type VideoPlayerProps, VideoFrame, VideoIframe, videoIframeSrc } from 'payload-video-streaming/react'
import { useEffect, useRef } from 'react'

export type BunnyPlayerProps = {
  /** Called once Bunny's player is ready to take commands. */
  onReady?: (player: Player) => void
} & VideoPlayerProps

export const BunnyPlayer = ({ className, onReady, options, source, title }: BunnyPlayerProps) => {
  const ref = useRef<HTMLIFrameElement>(null)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  const src = videoIframeSrc(source, options)

  useEffect(() => {
    const iframe = ref.current
    if (!iframe || source.provider !== 'bunny') {
      return
    }
    let player: Player | undefined
    let cancelled = false
    // player.js only connects if the Player exists before Bunny's player announces itself, which it
    // does once, as soon as it loads. So load player.js first, then point the iframe at the video
    // and create the Player in the same tick: the iframe can't load before this code finishes.
    void import('player.js').then(({ default: playerjs }) => {
      if (cancelled) {
        return
      }
      iframe.src = src
      player = new playerjs.Player(iframe)
      player.on('ready', () => onReadyRef.current?.(player!))
    })
    return () => {
      cancelled = true
      player?.off('ready')
    }
  }, [source.provider, src])

  if (source.provider !== 'bunny') {
    return <VideoIframe className={className} options={options} source={source} title={title} />
  }
  return (
    <VideoFrame className={className} options={options} source={source}>
      <iframe
        allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        ref={ref} // `src` is set once player.js is listening (see above)
        style={{ border: 0, height: '100%', inset: 0, position: 'absolute', width: '100%' }}
        title={title}
      />
    </VideoFrame>
  )
}
