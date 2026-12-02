// Frontend rendering for videos from any provider. No Payload or Next.js imports: use it in any React
// app (Server or Client Components). Files that need the browser carry their own 'use client'.
export type { ClientVideoProps } from '../frontend/ClientVideo.js'
export { ClientVideo } from '../frontend/ClientVideo.js'
export { DEFAULT_VIDEO_BLOCK_SLUG, VIDEO_BLOCK_ASPECT_RATIOS } from '../frontend/constants.js'
export type { VideoJSXConvertersArgs } from '../frontend/converters.js'
export { videoJSXConverters } from '../frontend/converters.js'
export type { VideoPlayerOptions, VideoSource } from '../frontend/source.js'
export {
  blockPlayerOptions,
  getVideoSource,
  IFRAME_PARAMS,
  isVideoSourceExpired,
  videoAspectRatio,
  videoDocId,
  videoIframeSrc,
} from '../frontend/source.js'
export type { UseVideoSourceOptions, UseVideoSourceResult } from '../frontend/useVideoSource.js'
export { useVideoSource } from '../frontend/useVideoSource.js'
export type { VideoBlockProps, VideoProps } from '../frontend/Video.js'
export { Video, VideoBlock } from '../frontend/Video.js'
export type { VideoPlayerComponent, VideoPlayerProps } from '../frontend/VideoIframe.js'
export { VideoFrame, VideoIframe, VideoPlaceholder } from '../frontend/VideoIframe.js'
