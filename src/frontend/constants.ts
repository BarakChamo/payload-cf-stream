/** @description Default slug of the video block (`videoBlock()`). */
export const DEFAULT_VIDEO_BLOCK_SLUG = 'video'

/**
 * @description Aspect ratio choices stored on the video block, and the CSS `aspect-ratio` each maps
 * to.
 */
export const VIDEO_BLOCK_ASPECT_RATIOS = {
	auto: 'auto',
	landscape: '16 / 9',
	portrait: '9 / 16',
	square: '1 / 1',
	standard: '4 / 3',
} as const
