import type { JSX } from 'react'

import { ClientVideo } from './ClientVideo.js'
import type { VideoPlayerOptions } from './source.js'
import { getVideoSource, isVideoSourceExpired, videoDocId } from './source.js'
import type { UseVideoSourceOptions } from './useVideoSource.js'
import type { VideoPlayerComponent } from './VideoIframe.js'
import { VideoIframe } from './VideoIframe.js'
import { VideoPlaceholder } from './VideoPlaceholder.js'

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

const NO_OPTIONS: VideoPlayerOptions = {}

/**
 * @description Renders a video with any player. Works in Server and Client Components.
 *
 * Populated videos with playback URLs render immediately, with no client-side fetching. Anything
 * else (an unpopulated id, or a private video the server couldn't sign) is resolved in the browser
 * by the REST API, so pass a Client Component as `player` in that case.
 */
export function Video({
	apiBase,
	className,
	collectionSlug,
	fetch,
	options = NO_OPTIONS,
	player,
	title,
	video,
}: VideoProps): JSX.Element | null {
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
