'use client'

import type { VideoPlayerOptions } from './source.js'
import type { UseVideoSourceOptions } from './useVideoSource.js'
import { useVideoSource } from './useVideoSource.js'
import type { VideoPlayerComponent } from './VideoIframe.js'
import { VideoIframe, VideoPlaceholder } from './VideoIframe.js'

export type ClientVideoProps = {
	className?: string
	options?: VideoPlayerOptions
	/**
	 * @description Player component; the provider's iframe player when omitted. Must be a Client
	 * Component.
	 */
	player?: VideoPlayerComponent
	title?: string
	/** @description A populated video document or its id. */
	video: unknown
} & UseVideoSourceOptions

/** @description Client-side counterpart of `Video`: fetches the source in the browser when needed. */
export const ClientVideo = ({
	apiBase,
	className,
	collectionSlug,
	fetch,
	options = {},
	player: Player = VideoIframe,
	title,
	video,
}: ClientVideoProps) => {
	const { error, source } = useVideoSource(video, { apiBase, collectionSlug, fetch })
	if (error) {
		return (
			<VideoPlaceholder
				className={className}
				label={error.message}
				options={options}
				source={null}
			/>
		)
	}
	if (!source) {
		return (
			<VideoPlaceholder
				className={className}
				label="Loading video…"
				options={options}
				source={null}
			/>
		)
	}
	if (!source.ready) {
		return (
			<VideoPlaceholder
				className={className}
				label="This video is still processing"
				options={options}
				source={source}
			/>
		)
	}
	return (
		<Player
			className={className}
			options={options}
			source={source}
			title={title ?? source.title ?? 'Video'}
		/>
	)
}
