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
export type {
  VideoUploaderControls,
  VideoUploaderProps,
  VideoUploaderState,
} from '../frontend/VideoUploader.js'
export { VideoUploader } from '../frontend/VideoUploader.js'
export type { UseVideoStatusOptions, UseVideoStatusResult } from '../frontend/useVideoStatus.js'
export { useVideoStatus } from '../frontend/useVideoStatus.js'
// Uploading from your own UI: the engine (no React), a single-upload hook and a multi-file queue.
export { createPluginApi, VideoApiError } from '../components/api.js'
export type { PluginApi } from '../components/api.js'
export { uploadVideoFile } from '../components/uploadFile.js'
export type { VideoUploadCallbacks, VideoUploadController, VideoUploadOptions } from '../components/uploadFile.js'
export { useUploadQueue } from '../components/useUploadQueue.js'
export type { QueuedUpload, QueuedUploadStatus, UploadQueueOptions } from '../components/useUploadQueue.js'
export { useVideoUpload } from '../components/useVideoUpload.js'
export type { UploadState } from '../components/useVideoUpload.js'
// Mux Data for your own player (pass in `mux-embed`).
export type { MuxDataOptions, MuxEmbed } from '../frontend/muxData.js'
export { monitorMuxData, muxDataMetadata } from '../frontend/muxData.js'
// Seek-preview thumbnails (WebVTT thumbnails tracks), for players without built-in support.
export type { StoryboardCue } from '../core/storyboard.js'
export { parseStoryboardVtt, storyboardCueAt } from '../core/storyboard.js'
export type { UseStoryboardResult } from '../frontend/useStoryboard.js'
export { useStoryboard } from '../frontend/useStoryboard.js'
