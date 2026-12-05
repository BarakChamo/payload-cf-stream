import type { Field, PayloadRequest } from 'payload'

import { VIDEO_STATUSES } from '../core/status.js'
import { hasText } from '../endpoints/shared.js'
import type { VideoService } from '../service.js'
import { i18nLabel as l, STATUS_KEYS } from '../translations/index.js'
import type { VideoDoc } from '../types.js'
import { slugOf } from '../utils/guards.js'
import { assetKeyHook, moderationField, ownerField, supports } from './accessFields.js'
import type { AdminClientProps } from './adminProps.js'
import { adminClientProps, PKG, readOnly } from './adminProps.js'
import { posterSection } from './poster.js'
import { detailsSection, storedFields } from './storedFields.js'

type DocData = null | Partial<VideoDoc> | undefined

const hasAsset = (data: DocData): boolean => hasText(data?.assetId)

/** @description A document as Payload reads it back: one with an id. */
const isStoredVideo = (doc: DocData): doc is VideoDoc =>
	typeof doc?.id === 'number' || typeof doc?.id === 'string'

interface PlaybackHookArgs {
	data?: Partial<VideoDoc>
	req: PayloadRequest
	siblingData?: Partial<VideoDoc>
}

/** @description Playback URLs for a document, for whoever may receive them (`null` without any). */
const readPlayback = async (
	service: VideoService,
	{ data, req, siblingData }: PlaybackHookArgs,
): Promise<unknown> => {
	const doc = siblingData ?? data
	if (!isStoredVideo(doc) || !hasText(doc.assetId)) {
		return null
	}
	try {
		const allowed = await service.checkExtraAccess(service.options.access.playback, req, doc)
		const playback = await service.getPlayback(doc, {
			localSigningOnly: true,
			req,
			sign: allowed,
		})
		// `access.playback` decides who receives playback URLs, signed or not.
		return allowed
			? playback
			: { ...playback, expiresAt: undefined, signed: false, token: undefined, urls: null }
	} catch (error) {
		req.payload.logger.warn({
			error,
			msg: `[${PKG}] could not build playback URLs for ${doc.assetId}`,
		})
		return null
	}
}

/** @description The virtual `playback` field's hook. */
const playbackHook =
	(service: VideoService) =>
	async (args: PlaybackHookArgs): Promise<unknown> =>
		readPlayback(service, args)

/** @description The list thumbnail and the upload / player field. */
const videoUiFields = (clientProps: AdminClientProps): Field[] => [
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Payload 4's `UIField` type lacks `disableListColumn` and label functions, which Payload 3 and 4 both honour at runtime
	{
		name: 'thumbnail',
		type: 'ui',
		admin: {
			components: { Cell: `${PKG}/client#ThumbnailCell`, Field: false },
			disableListColumn: false,
		},
		label: l('payload-video-streaming:fieldPreview'),
	} as Field,
	{
		name: 'videoField',
		type: 'ui',
		admin: {
			components: {
				Field: { clientProps, path: `${PKG}/client#VideoField` },
			},
		},
	},
]

/** @description Audio tracks: an editing tool, so above the stats tables. */
const audioTracksPanel = (service: VideoService, clientProps: AdminClientProps): Field => ({
	name: 'audioTracksPanel',
	type: 'ui',
	admin: {
		components: {
			Field: {
				clientProps: {
					...clientProps,
					sourceCollection: service.options.audioTracks.sourceCollection,
				},
				path: `${PKG}/client#AudioTracksField`,
			},
		},
		condition: hasAsset,
	},
})

/**
 * @description Viewing stats, after the editing tools: long tables shouldn't push them down the
 * page.
 */
const viewingStatsPanel = (
	service: VideoService,
	clientProps: AdminClientProps,
	admin: Exclude<VideoService['options']['stats']['admin'], false>,
): Field => ({
	name: 'viewingStats',
	type: 'ui',
	admin: {
		components: {
			Field: {
				clientProps: {
					...clientProps,
					panel: { ...admin, defaultRange: service.options.stats.defaultRange },
				},
				path: `${PKG}/client#VideoStatsField`,
			},
		},
		condition: hasAsset,
	},
})

/** @description The admin UI fields above the stored ones (preview, poster, audio tracks, stats). */
const editorFields = (service: VideoService, enabled: boolean): Field[] => {
	const clientProps = adminClientProps(service)
	const { audioTracks, stats } = service.options
	const showAudio =
		enabled &&
		audioTracks.enabled &&
		service.providers.all.some((p) => service.audioTracksEnabled(p))
	return [
		{ name: 'title', type: 'text', index: true, label: l('payload-video-streaming:fieldTitle') },
		...(enabled ? videoUiFields(clientProps) : []),
		posterSection(service, enabled, clientProps),
		...(showAudio ? [audioTracksPanel(service, clientProps)] : []),
		...(enabled && stats.enabled && stats.admin !== false
			? [viewingStatsPanel(service, clientProps, stats.admin)]
			: []),
	]
}

const watermarkField = (slug: string): Field => ({
	name: 'watermark',
	type: 'relationship',
	// Set by the plugin when the video is uploaded: the watermark is part of the encoded video.
	access: { create: () => false, update: () => false },
	admin: {
		...readOnly,
		description: l('payload-video-streaming:descWatermark'),
		position: 'sidebar',
	},
	label: l('payload-video-streaming:fieldWatermark'),
	relationTo: slugOf(slug),
})

/** @description The sidebar fields: provider, watermark, owner, moderation, asset and status. */
const sidebarFields = (service: VideoService): Field[] => {
	const { moderation, ownership, watermarks } = service.options
	const perVideoSigning = supports(service, (caps) => caps.signedPlayback === 'video')
	return [
		{
			name: 'provider',
			type: 'text',
			admin: {
				...readOnly,
				description: l('payload-video-streaming:descProvider'),
				position: 'sidebar',
			},
			...(hasText(service.providers.defaultId)
				? { defaultValue: service.providers.defaultId }
				: {}),
			index: true,
			label: l('payload-video-streaming:fieldProvider'),
		},
		...(watermarks ? [watermarkField(watermarks.slug)] : []),
		...(ownership ? [ownerField(ownership)] : []),
		...(moderation ? [moderationField(moderation)] : []),
		{
			name: 'assetId',
			type: 'text',
			admin: {
				...readOnly,
				description: l('payload-video-streaming:descAssetId'),
				position: 'sidebar',
			},
			index: true,
			label: l('payload-video-streaming:fieldAssetId'),
		},
		{
			name: 'assetKey',
			type: 'text',
			admin: { hidden: true },
			hooks: { beforeChange: [assetKeyHook] },
			unique: true,
		},
		{
			name: 'status',
			type: 'select',
			admin: { ...readOnly, position: 'sidebar' },
			index: true,
			label: l('payload-video-streaming:fieldStatus'),
			options: VIDEO_STATUSES.map((value) => ({ label: l(STATUS_KEYS[value]), value })),
		},
		{
			name: 'readyToStream',
			type: 'checkbox',
			admin: { ...readOnly, position: 'sidebar' },
			defaultValue: false,
			label: l('payload-video-streaming:fieldReadyToStream'),
		},
		{
			name: 'signedPlayback',
			type: 'checkbox',
			// Read-only: it mirrors the provider's `signedPlayback` setting, the same for all of its videos
			// (editable only for custom providers that sign per video).
			access: { update: ({ doc }: { doc?: VideoDoc }) => perVideoSigning(doc) },
			admin: {
				description: l('payload-video-streaming:descSignedPlayback'),
				position: 'sidebar',
			},
			defaultValue: service.options.upload.signedPlayback,
			label: l('payload-video-streaming:fieldSignedPlayback'),
		},
	]
}

/** @description Fields managed by the providers (kept in sync by the plugin). */
export const buildFields = (service: VideoService, enabled: boolean): Field[] => {
	const fields: Field[] = [
		...editorFields(service, enabled),
		...sidebarFields(service),
		detailsSection(enabled),
		...storedFields(supports(service, (caps) => caps.allowedOrigins)),
	]

	if (enabled && service.options.playback.populateOnRead) {
		fields.push({
			name: 'playback',
			type: 'json',
			admin: { hidden: true },
			hooks: { afterRead: [playbackHook(service)] },
			virtual: true,
		})
	}

	return fields
}
