/** @description The watermarks collection's fields (see `../watermarks.ts`). */
import type { Field } from 'payload'

import { WATERMARK_POSITIONS } from '../core/provider.js'
import { i18nLabel as l, looseT, translate } from '../translations/index.js'
import type { WatermarkDoc } from '../types.js'
import { isNonEmptyString, isTruthy, slugOf } from '../utils/guards.js'

const POSITION_LABELS = {
	'bottom-left': 'payload-video-streaming:watermarkPositionBottomLeft',
	'bottom-right': 'payload-video-streaming:watermarkPositionBottomRight',
	center: 'payload-video-streaming:watermarkPositionCenter',
	'top-left': 'payload-video-streaming:watermarkPositionTopLeft',
	'top-right': 'payload-video-streaming:watermarkPositionTopRight',
} as const

/** @description An http(s) URL without whitespace. */
export const IMAGE_URL_RE = /^https?:\/\/\S+$/u

type Key = Parameters<typeof l>[0]

const percent = (
	name: string,
	label: Key,
	defaultValue: number,
	min: number,
	max: number,
	description?: Key,
): Field => ({
	name,
	type: 'number',
	admin: { description: description === undefined ? undefined : l(description) },
	defaultValue,
	label: l(label),
	max,
	min,
	required: true,
})

/** @description Validates `url`: required (an http(s) URL) unless an image is chosen. */
const validateUrlFor =
	(imageCollection: string | undefined) =>
	(
		value: unknown,
		{ req, siblingData }: { req?: { t?: unknown }; siblingData?: Partial<WatermarkDoc> },
	): string | true => {
		const ok = isTruthy(value)
			? typeof value === 'string' && IMAGE_URL_RE.test(value)
			: isNonEmptyString(imageCollection) && isTruthy(siblingData?.image)
		return ok || translate(looseT(req?.t), 'payload-video-streaming:watermarkValidateImage')
	}

const imageFields = (imageCollection: string | undefined): Field[] =>
	isNonEmptyString(imageCollection)
		? [
				{
					name: 'image',
					type: 'upload',
					admin: { description: l('payload-video-streaming:watermarkDescImage') },
					label: l('payload-video-streaming:watermarkFieldImage'),
					relationTo: slugOf(imageCollection),
				},
			]
		: []

/** @description The watermarks collection's fields; `imageCollection` adds an image picker. */
export const watermarkFields = (imageCollection: string | undefined): Field[] => {
	const hasImages = isNonEmptyString(imageCollection)
	return [
		{
			name: 'name',
			type: 'text',
			index: true,
			label: l('payload-video-streaming:watermarkFieldName'),
			required: true,
			unique: true,
		},
		...imageFields(imageCollection),
		{
			name: 'url',
			type: 'text',
			admin: {
				...(hasImages
					? {
							condition: (_: unknown, siblingData?: Partial<WatermarkDoc>) =>
								!isTruthy(siblingData?.image),
						}
					: {}),
				description: l(
					hasImages
						? 'payload-video-streaming:watermarkDescUrl'
						: 'payload-video-streaming:watermarkDescImage',
				),
				placeholder: 'https://example.com/logo.png',
			},
			label: l('payload-video-streaming:watermarkFieldUrl'),
			validate: validateUrlFor(imageCollection),
		},
		{
			name: 'position',
			type: 'select',
			defaultValue: 'top-right',
			label: l('payload-video-streaming:watermarkFieldPosition'),
			options: WATERMARK_POSITIONS.map((value) => ({ label: l(POSITION_LABELS[value]), value })),
			required: true,
		},
		{
			type: 'row',
			fields: [
				percent(
					'margin',
					'payload-video-streaming:watermarkFieldMargin',
					5,
					0,
					50,
					'payload-video-streaming:watermarkDescMargin',
				),
				percent(
					'scale',
					'payload-video-streaming:watermarkFieldScale',
					15,
					1,
					100,
					'payload-video-streaming:watermarkDescScale',
				),
				percent('opacity', 'payload-video-streaming:watermarkFieldOpacity', 100, 0, 100),
			],
		},
		{ name: 'imageUrl', type: 'text', admin: { hidden: true } },
		{ name: 'profiles', type: 'json', admin: { hidden: true } },
	]
}
