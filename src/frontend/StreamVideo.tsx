import type { StreamPlayerComponent } from './StreamIframe.js'
import type { StreamPlayerOptions } from './source.js'
import type { UseStreamSourceOptions } from './useStreamSource.js'

import { StreamClientVideo } from './StreamClientVideo.js'
import { StreamIframe, StreamPlaceholder } from './StreamIframe.js'
import { blockPlayerOptions, getStreamSource, isStreamSourceExpired, streamVideoId } from './source.js'

export type StreamVideoProps = {
  className?: string
  options?: StreamPlayerOptions
  /**
   * Any player component: it receives `{ source, options, title }` and renders whatever player you
   * like with `source.hls`, `source.dash` or `source.iframe`. Default: Cloudflare's iframe player.
   */
  player?: StreamPlayerComponent
  title?: string
  /** A video relationship value: the populated document (`depth >= 1`), or just its id. */
  video: unknown
} & UseStreamSourceOptions

/**
 * Renders a Cloudflare Stream video with any player. Works in Server and Client Components.
 *
 * Populated videos with playback URLs render immediately, with no client-side fetching. Anything else
 * (an unpopulated id, or a private video the server couldn't sign) is resolved in the browser by the
 * REST API, so pass a Client Component as `player` in that case.
 */
export const StreamVideo = ({ apiBase, className, collectionSlug, fetch, options = {}, player, title, video }: StreamVideoProps) => {
  const source = getStreamSource(video)
  if (!source || isStreamSourceExpired(source)) {
    if (streamVideoId(video) === null) {
      return null
    }
    return (
      <StreamClientVideo
        apiBase={apiBase}
        className={className}
        collectionSlug={collectionSlug}
        fetch={fetch}
        options={options}
        player={player}
        title={title}
        video={video}
      />
    )
  }
  if (!source.ready) {
    return <StreamPlaceholder className={className} label="This video is still processing" options={options} source={source} />
  }
  const Player = player ?? StreamIframe
  return <Player className={className} options={options} source={source} title={title ?? source.title ?? 'Video'} />
}

export type VideoBlockProps = {
  /** The block's data: `{ video, autoplay, muted, … }` from a blocks field or a Lexical block node's `fields`. */
  block: unknown
} & Omit<StreamVideoProps, 'options' | 'title' | 'video'> & {
    /** Overrides for the options stored on the block. */
    options?: StreamPlayerOptions
  }

/** Renders a `cfStreamVideoBlock()` block, applying the player settings editors chose. */
export const VideoBlock = ({ block, options, ...props }: VideoBlockProps) => {
  const data = (typeof block === 'object' && block !== null ? block : {}) as { caption?: unknown; title?: unknown; video?: unknown }
  const caption = typeof data.caption === 'string' && data.caption ? data.caption : undefined
  const player = <StreamVideo {...props} options={{ ...blockPlayerOptions(block), ...options }} title={caption} video={data.video} />
  if (!caption) {
    return player
  }
  return (
    <figure data-cf-stream-block="" style={{ margin: 0 }}>
      {player}
      <figcaption>{caption}</figcaption>
    </figure>
  )
}
