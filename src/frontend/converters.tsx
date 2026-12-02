import type { ReactNode } from 'react'

import type { VideoBlockProps } from './StreamVideo.js'

import { DEFAULT_VIDEO_BLOCK_SLUG } from './constants.js'
import { VideoBlock } from './StreamVideo.js'

export type CFStreamJSXConvertersArgs = {
  /** Block slug if you changed it in `cfStreamVideoBlock({ slug })`. Default `cfStreamVideo`. */
  slug?: string
} & Omit<VideoBlockProps, 'block'>

/**
 * Lexical JSX converters for the video block, for `RichText` from `@payloadcms/richtext-lexical/react`:
 *
 * ```tsx
 * <RichText data={post.content} converters={({ defaultConverters }) => ({
 *   ...defaultConverters,
 *   blocks: { ...defaultConverters.blocks, ...cfStreamJSXConverters({ player: MyPlayer }).blocks },
 * })} />
 * ```
 *
 * Typed loosely so it works with the converter types of every Payload version.
 */
export const cfStreamJSXConverters = ({
  slug = DEFAULT_VIDEO_BLOCK_SLUG,
  ...props
}: CFStreamJSXConvertersArgs = {}): { blocks: Record<string, (args: { node: { fields?: unknown } }) => ReactNode> } => ({
  blocks: {
    [slug]: ({ node }) => <VideoBlock {...props} block={node.fields} />,
  },
})
