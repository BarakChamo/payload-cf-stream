import type { JSX } from 'react'

import { blockPlayerOptions } from './source.js'
import type { VideoPlayerOptions } from './source.js'
import type { VideoProps } from './VideoView.js'
import { Video } from './VideoView.js'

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
export function VideoBlock({
	apiBase,
	block,
	className,
	collectionSlug,
	fetch,
	options,
	player,
}: VideoBlockProps): JSX.Element | null {
	const data: { caption?: unknown; video?: unknown } =
		typeof block === 'object' && block !== null ? block : {}
	const caption = typeof data.caption === 'string' && data.caption ? data.caption : undefined
	const rendered = (
		<Video
			apiBase={apiBase}
			className={className}
			collectionSlug={collectionSlug}
			fetch={fetch}
			options={{ ...blockPlayerOptions(block), ...options }}
			player={player}
			title={caption}
			video={data.video}
		/>
	)
	if (caption === undefined) {
		return rendered
	}
	return (
		<figure data-video-block="" style={{ margin: 0 }}>
			{rendered}
			<figcaption>{caption}</figcaption>
		</figure>
	)
}
