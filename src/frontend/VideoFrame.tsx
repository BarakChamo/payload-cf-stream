import type { CSSProperties, JSX, ReactNode } from 'react'

import type { VideoPlayerOptions, VideoSource } from './source.js'
import { videoAspectRatio } from './source.js'

/** @description Fills the frame: the style of the player or placeholder inside it. */
export const FRAME_FILL: CSSProperties = {
	border: 0,
	height: '100%',
	inset: 0,
	position: 'absolute',
	width: '100%',
}

/** @description Wraps a player in a box with the video's aspect ratio. */
export function VideoFrame({
	children,
	className,
	options,
	source,
}: {
	children?: ReactNode
	className?: string
	options?: VideoPlayerOptions
	source: null | VideoSource
}): JSX.Element {
	return (
		<div
			className={className}
			data-video-frame=""
			style={{
				aspectRatio: videoAspectRatio(source, options),
				background: '#000',
				position: 'relative',
				width: '100%',
			}}
		>
			{children}
		</div>
	)
}
