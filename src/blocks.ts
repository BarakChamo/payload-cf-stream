import type { Block, Field } from 'payload'

import { videoField } from './fields.js'
import type { VIDEO_BLOCK_ASPECT_RATIOS } from './frontend/constants.js'
import { DEFAULT_VIDEO_BLOCK_SLUG } from './frontend/constants.js'
import { DEFAULT_COLLECTION_SLUG } from './options.js'
import { i18nLabel as l } from './translations/index.js'
import { payloadMajorVersion } from './utils/version.js'

export { DEFAULT_VIDEO_BLOCK_SLUG, VIDEO_BLOCK_ASPECT_RATIOS } from './frontend/constants.js'

export interface VideoBlockArgs {
	/** @description Slug of the videos collection if you changed it. */
	collectionSlug?: string
	/** @description Default values for the player settings editors see. */
	defaults?: {
		aspectRatio?: keyof typeof VIDEO_BLOCK_ASPECT_RATIOS
		autoplay?: boolean
		controls?: boolean
		loop?: boolean
		muted?: boolean
	}
	/**
	 * @description Adjust the block's fields, e.g. `(fields) => [...fields, { name: 'theme', type:
	 * 'select', … }]`.
	 */
	fields?: (fields: Field[]) => Field[]
	/** @description TypeScript interface name for generated types. Default `VideoBlock`. */
	interfaceName?: string
	labels?: Block['labels']
	/** @description Block slug. Default `video`. */
	slug?: string
}

/**
 * @description A video block for Payload `blocks` fields (layout builders) and the Lexical editor
 * (`BlocksFeature({ blocks: [videoBlock()] })`). Stores the video relationship, an optional
 * caption and player settings. Render it with `VideoBlock` or `videoJSXConverters` from
 * `payload-video-streaming/react`, with the provider's player or any player you like.
 */
export const videoBlock = ({
	slug = DEFAULT_VIDEO_BLOCK_SLUG,
	collectionSlug = DEFAULT_COLLECTION_SLUG,
	defaults = {},
	fields: adjustFields,
	interfaceName = 'VideoBlock',
	labels = {
		plural: l('payload-video-streaming:blockPlural'),
		singular: l('payload-video-streaming:blockSingular'),
	},
}: VideoBlockArgs = {}): Block => {
	const fields: Field[] = [
		videoField({
			name: 'video',
			collectionSlug,
			label: l('payload-video-streaming:fieldVideo'),
			required: true,
		}),
		{ name: 'caption', type: 'text', label: l('payload-video-streaming:fieldCaption') },
		{
			type: 'collapsible',
			admin: { initCollapsed: true },
			fields: [
				{
					type: 'row',
					fields: [
						{
							name: 'autoplay',
							type: 'checkbox',
							admin: { description: l('payload-video-streaming:descAutoplay') },
							defaultValue: defaults.autoplay ?? false,
							label: l('payload-video-streaming:fieldAutoplay'),
						},
						{
							name: 'muted',
							type: 'checkbox',
							defaultValue: defaults.muted ?? false,
							label: l('payload-video-streaming:fieldMuted'),
						},
						{
							name: 'loop',
							type: 'checkbox',
							defaultValue: defaults.loop ?? false,
							label: l('payload-video-streaming:fieldLoop'),
						},
						{
							name: 'controls',
							type: 'checkbox',
							defaultValue: defaults.controls ?? true,
							label: l('payload-video-streaming:fieldControls'),
						},
					],
				},
				{
					type: 'row',
					fields: [
						{
							name: 'startTime',
							type: 'number',
							admin: { description: l('payload-video-streaming:descStartTime') },
							label: l('payload-video-streaming:fieldStartTime'),
							min: 0,
						},
						{
							name: 'aspectRatio',
							type: 'select',
							defaultValue: defaults.aspectRatio ?? 'auto',
							label: l('payload-video-streaming:fieldAspectRatio'),
							options: [
								{ label: l('payload-video-streaming:aspectRatioAuto'), value: 'auto' },
								{ label: '16:9', value: 'landscape' },
								{ label: '9:16', value: 'portrait' },
								{ label: '4:3', value: 'standard' },
								{ label: '1:1', value: 'square' },
							],
						},
						{
							name: 'defaultTextTrack',
							type: 'text',
							admin: { description: l('payload-video-streaming:descDefaultCaptions') },
							label: l('payload-video-streaming:fieldDefaultCaptions'),
						},
					],
				},
			],
			label: l('payload-video-streaming:sectionPlayerSettings'),
		},
	]
	return {
		slug,
		admin: {
			components: {
				Label: {
					clientProps: { collectionSlug },
					path: 'payload-video-streaming/client#VideoBlockLabel',
				},
			},
		},
		fields: adjustFields ? adjustFields(fields) : fields,
		interfaceName,
		labels,
	}
}

/**
 * @description Field props that reference blocks registered in `config.blocks` by slug, in the
 * shape the installed Payload version expects (`blockReferences` on Payload 3, `blocks` on Payload
 * 4):
 *
 * ```ts
 * ;({ name: 'layout', type: 'blocks', ...videoBlockReferences('video', 'hero') })
 * ```
 *
 * Lexical's `BlocksFeature({ blocks: ['video'] })` accepts slugs directly on both versions.
 */
export const videoBlockReferences = (...slugs: string[]): { blocks: Block[] } =>
	// Typed as `Block[]` so the result spreads into any blocks field, whether or not the slugs are in
	// your generated types yet; Payload resolves the references at runtime.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- deliberate: slugs stand in for Block configs, which Payload resolves at runtime
	(payloadMajorVersion() === 3
		? { blockReferences: slugs, blocks: [] }
		: { blocks: slugs }) as unknown as { blocks: Block[] }
