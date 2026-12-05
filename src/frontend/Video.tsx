import { ClientVideo } from './ClientVideo.js'
import type { VideoPlayerOptions } from './source.js'
import { blockPlayerOptions, getVideoSource, isVideoSourceExpired, videoDocId } from './source.js'
import type { UseVideoSourceOptions } from './useVideoSource.js'
import type { VideoPlayerComponent } from './VideoIframe.js'
import { VideoIframe, VideoPlaceholder } from './VideoIframe.js'

export type VideoProps = {
	className?: string
	options?: VideoPlayerOptions
	/**
	 * @description Any player component: it receives `{ source, options, title }` and renders
	 * whatever player you like with `source.hls`, `source.dash` or `source.iframe`. Default: the
	 * provider's iframe player.
	 */
	player?: VideoPlayerComponent
	title?: string
	/** @description A video relationship value: the populated document (`depth >= 1`), or just its id. */
	video: unknown
} & UseVideoSourceOptions

/**
 * @description Renders a video with any player. Works in Server and Client Components.
 *
 * Populated videos with playback URLs render immediately, with no client-side fetching. Anything
 * else (an unpopulated id, or a private video the server couldn't sign) is resolved in the browser
 * by the REST API, so pass a Client Component as `player` in that case.
 */
export const Video = ({
	apiBase,
	className,
	collectionSlug,
	fetch,
	options = {},
	player,
	title,
	video,
}: VideoProps) => {
	const source = getVideoSource(video)
	if (!source || isVideoSourceExpired(source)) {
		if (videoDocId(video) === null) {
			return null
		}
		return (
			<ClientVideo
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
		return (
			<VideoPlaceholder
				className={className}
				label="This video is still processing"
				options={options}
				source={source}
			/>
		)
	}
	const Player = player ?? VideoIframe
	return (
		<Player
			className={className}
			options={options}
			source={source}
			title={title ?? source.title ?? 'Video'}
		/>
	)
}

export type VideoBlockProps = {
	/**
	 * @description The block's data: `{ video, autoplay, muted, … }` from a blocks field or a Lexical
	 * block node's `fields`.
	 */
	block: unknown
} & Omit<VideoProps, 'options' | 'title' | 'video'> & {
		/** @description Overrides for the options stored on the block. */
		options?: VideoPlayerOptions
	}

/** @description Renders a `videoBlock()` block, applying the player settings editors chose. */
export const VideoBlock = ({ block, options, ...props }: VideoBlockProps) => {
	const data = (typeof block === 'object' && block !== null ? block : {}) as {
		caption?: unknown
		title?: unknown
		video?: unknown
	}
	const caption = typeof data.caption === 'string' && data.caption ? data.caption : undefined
	const player = (
		<Video
			{...props}
			options={{ ...blockPlayerOptions(block), ...options }}
			title={caption}
			video={data.video}
		/>
	)
	if (!caption) {
		return player
	}
	return (
		<figure data-video-block="" style={{ margin: 0 }}>
			{player}
			<figcaption>{caption}</figcaption>
		</figure>
	)
}
