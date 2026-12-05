import type { JSX } from 'react'

import type { VideoPlayerOptions, VideoSource } from './source.js'
import { FRAME_FILL, VideoFrame } from './VideoFrame.js'

/** @description Shown while a video is processing or its source is loading. */
export function VideoPlaceholder({
	className,
	label,
	options,
	source,
}: {
	className?: string
	label: string
	options?: VideoPlayerOptions
	source: null | VideoSource
}): JSX.Element {
	return (
		<VideoFrame className={className} options={options} source={source}>
			<div
				aria-live="polite"
				data-video-placeholder=""
				// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a styled overlay box (users may target div[data-video-placeholder]); <output> would change the public markup
				role="status"
				style={{
					...FRAME_FILL,
					alignItems: 'center',
					backgroundImage: source?.ready === true ? `url("${source.poster}")` : undefined,
					backgroundPosition: 'center',
					backgroundSize: 'cover',
					color: '#eee',
					display: 'flex',
					font: '14px system-ui, sans-serif',
					justifyContent: 'center',
				}}
			>
				{label}
			</div>
		</VideoFrame>
	)
}
