import type { JSX, ReactNode } from 'react'

import type { VideoPlayerOptions, VideoSource } from './source.js'
import { videoIframeSrc } from './source.js'
import { FRAME_FILL, VideoFrame } from './VideoFrame.js'

export { VideoFrame } from './VideoFrame.js'
export { VideoPlaceholder } from './VideoPlaceholder.js'

/**
 * @description Props every player component receives: pass any component with this shape as
 * `player`.
 */
export interface VideoPlayerProps {
	className?: string
	options: VideoPlayerOptions
	source: VideoSource
	/** @description Accessible name for the player (the video's title, or "Video"). */
	title: string
}

/**
 * @description A player component, e.g. `({ source, options }) => <MediaPlayer src={source.hls}
 * autoPlay={options.autoplay} />`. When videos may need to be fetched in the browser (unpopulated
 * relationships, or private videos without a signing key) and you render from a Server Component,
 * make it a Client Component.
 */
export type VideoPlayerComponent = (props: VideoPlayerProps) => ReactNode

/**
 * @description The provider's iframe player – the default player. No client-side JavaScript; works in Server
 * Components. The provider handles adaptive bitrate, captions, audio tracks and accessibility.
 */
export function VideoIframe({ className, options, source, title }: VideoPlayerProps): JSX.Element {
	return (
		<VideoFrame className={className} options={options} source={source}>
			{/* oxlint-disable-next-line react/iframe-missing-sandbox -- the provider's own player; a sandbox would break its scripts, storage and fullscreen */}
			<iframe
				allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen"
				allowFullScreen
				loading="lazy"
				src={videoIframeSrc(source, options)}
				style={FRAME_FILL}
				title={title}
			/>
		</VideoFrame>
	)
}
