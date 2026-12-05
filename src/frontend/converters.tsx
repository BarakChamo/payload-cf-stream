import type { ReactNode } from 'react'

import { DEFAULT_VIDEO_BLOCK_SLUG } from './constants.js'
import type { VideoBlockProps } from './Video.js'
import { VideoBlock } from './Video.js'

export type VideoJSXConvertersArgs = {
	/** @description Block slug if you changed it in `videoBlock({ slug })`. Default `video`. */
	slug?: string
} & Omit<VideoBlockProps, 'block'>

/**
 * @description Lexical JSX converters for the video block, for `RichText` from
 * `@payloadcms/richtext-lexical/react`:
 *
 * ```tsx
 * ;<RichText
 * 	data={post.content}
 * 	converters={({ defaultConverters }) => ({
 * 		...defaultConverters,
 * 		blocks: {
 * 			...defaultConverters.blocks,
 * 			...videoJSXConverters({ player: MyPlayer }).blocks,
 * 		},
 * 	})}
 * />
 * ```
 *
 * Typed loosely so it works with the converter types of every Payload version.
 */
export const videoJSXConverters = ({
	slug = DEFAULT_VIDEO_BLOCK_SLUG,
	...props
}: VideoJSXConvertersArgs = {}): {
	blocks: Record<string, (args: { node: { fields?: unknown } }) => ReactNode>
} => ({
	blocks: {
		[slug]: ({ node }) => <VideoBlock {...props} block={node.fields} />,
	},
})
