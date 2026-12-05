/**
 * @description A block of your own that contains a video: a hero section with a heading, a call to action and a
 * background video. Any block (or field group) can hold a `videoField()`. Editors can pick a video
 * or upload one right there.
 *
 * { name: 'layout', type: 'blocks', blocks: [heroBlock, …] }
 */
import type { Block } from 'payload'
import { videoField } from 'payload-video-streaming'

export const heroBlock: Block = {
	slug: 'hero',
	fields: [
		{ name: 'heading', type: 'text', required: true },
		{
			name: 'cta',
			type: 'group',
			fields: [
				{ name: 'label', type: 'text' },
				{ name: 'href', type: 'text' },
			],
		},
		videoField({ name: 'background', label: 'Background video', required: true }),
	],
	interfaceName: 'HeroBlock',
}
