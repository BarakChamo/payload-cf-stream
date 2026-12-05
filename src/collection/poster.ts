import type { Field, PayloadRequest } from 'payload'

import { posterCapabilities } from '../core/provider.js'
import { hasText } from '../endpoints/shared.js'
import type { VideoService } from '../service.js'
import { i18nLabel as l, translate } from '../translations/index.js'
import type { LooseT } from '../translations/index.js'
import type { VideoDoc } from '../types.js'
import { isRecord, slugOf, textOf } from '../utils/guards.js'
import { resolveImageUrl } from '../utils/imageUrl.js'
import type { AdminClientProps } from './adminProps.js'
import { PKG } from './adminProps.js'

/** @description Field data as admin conditions and validators receive it. */
type DocData = null | Partial<VideoDoc> | undefined

/**
 * @description Resolves `poster.image` to an absolute URL in `poster.imageUrl`, so reads need no
 * lookup and providers that fetch the image (Bunny) get a URL. Runs in the collection's
 * `beforeChange`, before the settings are pushed to the provider.
 */
export const resolvePosterImage = async (
	service: VideoService,
	poster: VideoDoc['poster'],
	req: PayloadRequest,
): Promise<null | string> => {
	const imageCollection = service.options.poster.imageCollection
	if (!hasText(imageCollection) || poster?.mode !== 'image') {
		return null
	}
	return resolveImageUrl(imageCollection, poster.image, req)
}

/**
 * @description The provider's poster support for a document (the default provider for new
 * documents).
 */
const posterSupport = (service: VideoService, doc: unknown) => {
	const id = (isRecord(doc) ? doc.provider : undefined) ?? service.providers.defaultId
	const provider =
		typeof id === 'string' && id !== '' && service.providers.has(id)
			? service.providers.get(id)
			: undefined
	return provider
		? posterCapabilities(provider.capabilities)
		: { animatedPoster: 'clip' as const, posterFrame: 'time' as const, storyboard: false as const }
}

const POSTER_MODES = [
	{ label: l('payload-video-streaming:posterModeFrame'), value: 'frame' },
	{ label: l('payload-video-streaming:posterModeAnimated'), value: 'animated' },
	{ label: l('payload-video-streaming:posterModeImage'), value: 'image' },
] as const

/** @description Payload's `t`, typed for plugin keys (Payload's own type only knows its keys). */
const isLooseT = (value: unknown): value is LooseT => typeof value === 'function'

const posterMode = (data: DocData): string => data?.poster?.mode ?? 'frame'

/** @description Whether the clip fields apply: an animated poster on a provider that cuts clips. */
const isClip = (service: VideoService, data: DocData): boolean =>
	posterMode(data) === 'animated' && posterSupport(service, data).animatedPoster === 'clip'

const modeValidator =
	(service: VideoService, imageCollection: string | undefined) =>
	(value: unknown, { data, req }: { data: unknown; req?: { t?: unknown } }): string | true => {
		const t = isLooseT(req?.t) ? req.t : undefined
		if (value !== undefined && value !== null && !POSTER_MODES.some((m) => m.value === value)) {
			return translate(t, 'payload-video-streaming:validatePosterMode', { mode: textOf(value) })
		}
		const support = posterSupport(service, data)
		if (value === 'animated' && support.animatedPoster === false) {
			return translate(t, 'payload-video-streaming:validatePosterAnimated')
		}
		if (value === 'image' && !hasText(imageCollection)) {
			return translate(t, 'payload-video-streaming:validatePosterImage')
		}
		return true
	}

const clipFields = (service: VideoService): Field => ({
	type: 'row',
	fields: [
		{
			name: 'clipStart',
			type: 'number',
			admin: {
				condition: (data: DocData) => isClip(service, data),
				description: l('payload-video-streaming:descSeconds'),
				step: 0.1,
			},
			label: l('payload-video-streaming:fieldClipStart'),
			min: 0,
		},
		{
			name: 'clipDuration',
			type: 'number',
			admin: {
				condition: (data: DocData) => isClip(service, data),
				description: l('payload-video-streaming:descClipLength'),
				step: 0.5,
			},
			defaultValue: 3,
			label: l('payload-video-streaming:fieldClipLength'),
			max: 10,
			min: 1,
		},
	],
})

const posterGroup = (service: VideoService, imageCollection: string | undefined): Field => ({
	name: 'poster',
	type: 'group',
	admin: { hideGutter: true },
	fields: [
		{
			name: 'mode',
			type: 'select',
			// Set by the picker's tabs.
			admin: { hidden: true },
			defaultValue: 'frame',
			options: hasText(imageCollection)
				? [...POSTER_MODES]
				: POSTER_MODES.filter((m) => m.value !== 'image'),
			validate: modeValidator(service, imageCollection),
		},
		{
			name: 'choice',
			type: 'number',
			// Set by the picker's thumbnail grid.
			admin: { hidden: true },
			label: l('payload-video-streaming:fieldThumbnail'),
			max: 5,
			min: 1,
		},
		clipFields(service),
		...(hasText(imageCollection)
			? [
					{
						name: 'image',
						type: 'upload',
						admin: { condition: (data: DocData) => posterMode(data) === 'image' },
						label: l('payload-video-streaming:fieldImage'),
						relationTo: slugOf(imageCollection),
					} satisfies Field,
				]
			: []),
		// The image's absolute URL, resolved when the video is saved (see `resolvePosterImage`).
		{ name: 'imageUrl', type: 'text', admin: { hidden: true } },
	],
	label: false,
})

/**
 * @description The poster: a frame (`thumbnailTime`, or one of the provider's generated thumbnails), an animated
 * clip, or an image from `poster.imageCollection`. The picker above the fields sets them.
 */
export const posterSection = (
	service: VideoService,
	enabled: boolean,
	clientProps: AdminClientProps,
): Field => {
	const imageCollection = service.options.poster.imageCollection
	const picker: Field[] = enabled
		? [
				{
					name: 'posterPicker',
					type: 'ui',
					admin: {
						components: {
							Field: {
								clientProps: { ...clientProps, imageCollection },
								path: `${PKG}/client#PosterPicker`,
							},
						},
					},
				},
			]
		: []
	return {
		type: 'collapsible',
		admin: { condition: (data: DocData) => hasText(data?.assetId), initCollapsed: false },
		fields: [
			...picker,
			posterGroup(service, imageCollection),
			{
				name: 'thumbnailTime',
				type: 'number',
				admin: {
					condition: (data: DocData) =>
						posterMode(data) === 'frame' && posterSupport(service, data).posterFrame === 'time',
					description: l('payload-video-streaming:descFrameTime'),
					step: 0.1,
				},
				label: l('payload-video-streaming:fieldFrameTime'),
				min: 0,
			},
		],
		label: l('payload-video-streaming:sectionPoster'),
	}
}
