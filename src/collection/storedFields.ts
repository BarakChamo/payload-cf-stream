import type { Field } from 'payload'

import { i18nLabel as l } from '../translations/index.js'
import type { VideoDoc } from '../types.js'
import { PKG, readOnly } from './adminProps.js'

/** @description A fresh admin config per date field (Payload may sanitize it in place). */
const dateAdmin = () => ({ ...readOnly, date: { pickerAppearance: 'dayAndTime' as const } })

/** @description The read-only asset details mirrored from the provider (sidebar, collapsed). */
export const detailsSection = (enabled: boolean): Field => ({
	type: 'collapsible',
	admin: { initCollapsed: true, position: 'sidebar' },
	fields: [
		{
			name: 'duration',
			type: 'number',
			admin: {
				...readOnly,
				...(enabled ? { components: { Cell: `${PKG}/client#DurationCell` } } : {}),
				description: l('payload-video-streaming:descSeconds'),
			},
			label: l('payload-video-streaming:fieldDuration'),
		},
		{
			type: 'row',
			fields: [
				{
					name: 'width',
					type: 'number',
					admin: readOnly,
					label: l('payload-video-streaming:fieldWidth'),
				},
				{
					name: 'height',
					type: 'number',
					admin: readOnly,
					label: l('payload-video-streaming:fieldHeight'),
				},
			],
		},
		{
			name: 'size',
			type: 'number',
			admin: { ...readOnly, description: l('payload-video-streaming:descBytes') },
			label: l('payload-video-streaming:fieldSize'),
		},
		{
			name: 'progress',
			type: 'number',
			admin: { ...readOnly, description: l('payload-video-streaming:descProgress') },
			label: l('payload-video-streaming:fieldProgress'),
			max: 100,
			min: 0,
		},
		{
			name: 'playbackId',
			type: 'text',
			admin: readOnly,
			index: true,
			label: l('payload-video-streaming:fieldPlaybackId'),
		},
		{
			name: 'uploadId',
			type: 'text',
			admin: readOnly,
			index: true,
			label: l('payload-video-streaming:fieldUploadId'),
		},
		{
			name: 'creator',
			type: 'text',
			admin: readOnly,
			label: l('payload-video-streaming:fieldCreator'),
		},
		{
			name: 'uploadedAt',
			type: 'date',
			admin: dateAdmin(),
			label: l('payload-video-streaming:fieldUploadedAt'),
		},
		{
			name: 'readyAt',
			type: 'date',
			admin: dateAdmin(),
			label: l('payload-video-streaming:fieldReadyAt'),
		},
		{
			name: 'lastSyncedAt',
			type: 'date',
			admin: dateAdmin(),
			label: l('payload-video-streaming:fieldLastSyncedAt'),
		},
		{
			name: 'error',
			type: 'group',
			admin: readOnly,
			fields: [
				{
					name: 'code',
					type: 'text',
					admin: readOnly,
					label: l('payload-video-streaming:fieldCode'),
				},
				{
					name: 'message',
					type: 'text',
					admin: readOnly,
					label: l('payload-video-streaming:fieldMessage'),
				},
			],
			label: l('payload-video-streaming:fieldError'),
		},
	],
	label: l('payload-video-streaming:sectionDetails'),
})

/**
 * @description Embedding settings and the hidden fields the plugin keeps in sync (captions, audio
 * tracks, downloads, replaced asset, raw provider data).
 */
export const storedFields = (
	perVideoOrigins: (doc: null | Partial<VideoDoc> | undefined) => boolean,
): Field[] => [
	{
		// Longer settings live in the main column (the sidebar is for short, at-a-glance fields).
		type: 'collapsible',
		admin: { initCollapsed: true },
		fields: [
			{
				name: 'allowedOrigins',
				type: 'text',
				admin: {
					condition: (data: null | Partial<VideoDoc> | undefined) => perVideoOrigins(data),
					description: l('payload-video-streaming:descAllowedOrigins'),
				},
				hasMany: true,
				label: l('payload-video-streaming:fieldAllowedOrigins'),
			},
			{
				name: 'meta',
				type: 'json',
				admin: { description: l('payload-video-streaming:descMeta') },
				label: l('payload-video-streaming:fieldMeta'),
			},
		],
		label: l('payload-video-streaming:sectionEmbedding'),
	},
	{
		name: 'captions',
		type: 'array',
		admin: { hidden: true },
		fields: [
			{ name: 'language', type: 'text', required: true },
			{ name: 'label', type: 'text' },
			{ name: 'generated', type: 'checkbox' },
			{ name: 'status', type: 'text' },
		],
	},
	{
		name: 'audioTracks',
		type: 'array',
		admin: { hidden: true },
		fields: [
			{ name: 'trackId', type: 'text', required: true },
			{ name: 'label', type: 'text' },
			{ name: 'language', type: 'text' },
			{ name: 'isDefault', type: 'checkbox' },
			{ name: 'status', type: 'text' },
		],
	},
	{
		name: 'downloads',
		type: 'group',
		admin: { hidden: true },
		fields: [
			{ name: 'mp4', type: 'text' },
			{ name: 'mp4Percent', type: 'number' },
			{ name: 'audio', type: 'text' },
			{ name: 'audioPercent', type: 'number' },
		],
	},
	{
		name: 'replacedAssetId',
		type: 'text',
		admin: { hidden: true },
		// Previous asset, deleted once its replacement is ready.
	},
	{
		name: 'providerData',
		type: 'json',
		admin: { hidden: true },
		// Raw provider payload from the last sync, for debugging (and Cloudflare's customer-code discovery).
	},
]
