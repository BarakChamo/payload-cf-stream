/** @description The `payload-cf-stream` schema, for reading old documents while migrating. */
import type { CollectionConfig, Field } from 'payload'

export const CF_STREAM_LEGACY_SLUG = 'cf-stream-videos'

const LEGACY_STATUSES = [
	'pendingupload',
	'downloading',
	'queued',
	'inprogress',
	'ready',
	'error',
	'live-inprogress',
]

/**
 * @description The `payload-cf-stream` fields whose names changed, hidden. Add them to the videos
 * collection while migrating in place, so the old values can still be read:
 *
 * ```ts
 * videoPlugin({
 * 	collection: {
 * 		slug: 'cf-stream-videos',
 * 		override: (c) => ({ ...c, fields: [...c.fields, ...cfStreamLegacyFields()] }),
 * 	},
 * })
 * ```
 */
export const cfStreamLegacyFields = (): Field[] => [
	{ name: 'streamUID', type: 'text', admin: { hidden: true }, index: true },
	{ name: 'encodingProgress', type: 'number', admin: { hidden: true } },
	{ name: 'requireSignedURLs', type: 'checkbox', admin: { hidden: true } },
	{ name: 'thumbnailTimestampPct', type: 'number', admin: { hidden: true } },
	{ name: 'replacedStreamUID', type: 'text', admin: { hidden: true } },
	{ name: 'cloudflare', type: 'json', admin: { hidden: true } },
]

/**
 * @description The `payload-cf-stream` collection's data schema, without hooks, endpoints or admin
 * components. Add it next to the plugin to copy its documents into the new collection with
 * `migrateFromCfStream()`, then remove it.
 */
export const cfStreamLegacyCollection = ({
	slug = CF_STREAM_LEGACY_SLUG,
}: { slug?: string } = {}): CollectionConfig => ({
	slug,
	admin: { group: 'Legacy', useAsTitle: 'title' },
	fields: [
		{ name: 'title', type: 'text', index: true },
		{ name: 'streamUID', type: 'text', index: true, unique: true },
		{ name: 'status', type: 'select', index: true, options: LEGACY_STATUSES },
		{ name: 'readyToStream', type: 'checkbox', defaultValue: false },
		{ name: 'requireSignedURLs', type: 'checkbox', defaultValue: false },
		{ name: 'allowedOrigins', type: 'text', hasMany: true },
		{ name: 'thumbnailTimestampPct', type: 'number', max: 1, min: 0 },
		{ name: 'duration', type: 'number' },
		{ name: 'width', type: 'number' },
		{ name: 'height', type: 'number' },
		{ name: 'size', type: 'number' },
		{ name: 'encodingProgress', type: 'number', max: 100, min: 0 },
		{ name: 'creator', type: 'text' },
		{ name: 'uploadedAt', type: 'date' },
		{ name: 'readyAt', type: 'date' },
		{ name: 'lastSyncedAt', type: 'date' },
		{
			name: 'error',
			type: 'group',
			fields: [
				{ name: 'code', type: 'text' },
				{ name: 'message', type: 'text' },
			],
		},
		{ name: 'meta', type: 'json' },
		{
			name: 'captions',
			type: 'array',
			fields: [
				{ name: 'language', type: 'text', required: true },
				{ name: 'label', type: 'text' },
				{ name: 'generated', type: 'checkbox' },
				{ name: 'status', type: 'text' },
			],
		},
		{
			name: 'downloads',
			type: 'group',
			fields: [
				{ name: 'mp4', type: 'text' },
				{ name: 'mp4Percent', type: 'number' },
				{ name: 'audio', type: 'text' },
				{ name: 'audioPercent', type: 'number' },
			],
		},
		{ name: 'replacedStreamUID', type: 'text' },
		{ name: 'cloudflare', type: 'json' },
	],
	labels: { plural: 'Legacy videos', singular: 'Legacy video' },
	timestamps: true,
	// As payload-cf-stream had it (Payload 4 would otherwise add version tables).
	versions: false,
})
