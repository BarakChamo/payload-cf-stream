'use client'

import type { StreamPlayerComponent } from './StreamIframe.js'
import type { StreamPlayerOptions } from './source.js'
import type { UseStreamSourceOptions } from './useStreamSource.js'

import { StreamIframe, StreamPlaceholder } from './StreamIframe.js'
import { useStreamSource } from './useStreamSource.js'

export type StreamClientVideoProps = {
  className?: string
  options?: StreamPlayerOptions
  /** Player component; Cloudflare's iframe player when omitted. Must be a Client Component. */
  player?: StreamPlayerComponent
  title?: string
  /** A populated video document or its id. */
  video: unknown
} & UseStreamSourceOptions

/** Client-side counterpart of `StreamVideo`: fetches the source in the browser when needed. */
export const StreamClientVideo = ({
  apiBase,
  className,
  collectionSlug,
  fetch,
  options = {},
  player: Player = StreamIframe,
  title,
  video,
}: StreamClientVideoProps) => {
  const { error, source } = useStreamSource(video, { apiBase, collectionSlug, fetch })
  if (error) {
    return <StreamPlaceholder className={className} label={error.message} options={options} source={null} />
  }
  if (!source) {
    return <StreamPlaceholder className={className} label="Loading video…" options={options} source={null} />
  }
  if (!source.ready) {
    return <StreamPlaceholder className={className} label="This video is still processing" options={options} source={source} />
  }
  return <Player className={className} options={options} source={source} title={title ?? source.title ?? 'Video'} />
}
