'use client'

/**
 * Bunny's player driven from the page: buttons that play, pause and seek, and the playback state
 * and position read back from player.js events. Built on ../../players/BunnyPlayer.tsx.
 */
import type { Player } from 'player.js'
import type { VideoPlayerProps } from 'payload-video-streaming/react'

import { useState } from 'react'

import { BunnyPlayer } from '../../players/BunnyPlayer.js'

type State = 'ended' | 'loading' | 'paused' | 'playing' | 'ready'

export const ControlledBunnyPlayer = (props: VideoPlayerProps) => {
  const [player, setPlayer] = useState<null | Player>(null)
  const [state, setState] = useState<State>('loading')
  const [seconds, setSeconds] = useState(0)

  const onReady = (ready: Player) => {
    ready.on('play', () => setState('playing'))
    ready.on('pause', () => setState('paused'))
    ready.on('ended', () => setState('ended'))
    ready.on('timeupdate', (data) => setSeconds(data.seconds))
    setPlayer(ready)
    setState('ready')
  }

  return (
    <div>
      <BunnyPlayer {...props} onReady={onReady} />
      <p data-player-state={state} data-testid="bunny-player-state" role="status">
        {state} · {seconds.toFixed(1)}s
      </p>
      <button
        disabled={!player}
        onClick={() => {
          player?.mute() // browsers only allow muted autoplay without a user gesture inside the iframe
          player?.play()
        }}
        type="button"
      >
        Play
      </button>
      <button disabled={!player} onClick={() => player?.pause()} type="button">
        Pause
      </button>
      <button disabled={!player} onClick={() => player?.setCurrentTime(5)} type="button">
        Jump to 0:05
      </button>
    </div>
  )
}
