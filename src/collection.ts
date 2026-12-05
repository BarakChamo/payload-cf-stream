import type { CollectionConfig } from 'payload'

import { adminClientProps, PKG } from './collection/adminProps.js'
import { buildFields } from './collection/fields.js'
import { afterChangeHook, afterDeleteHook, beforeChangeHook } from './collection/hooks.js'
import { buildEndpoints } from './endpoints/index.js'
import type { VideoService } from './service.js'
import { i18nLabel as l } from './translations/index.js'
import { payloadMajorVersion } from './utils/version.js'

/**
 * @description The sibling values the virtual `playback` field needs even when a query uses
 * `select` (e.g. the admin list view only selects visible columns).
 */
const forcedSelect = (service: VideoService, enabled: boolean): Record<string, true> => ({
	assetId: true,
	downloads: true,
	duration: true,
	playbackId: true,
	provider: true,
	providerData: true,
	readyToStream: true,
	signedPlayback: true,
	status: true,
	...(enabled && service.options.playback.populateOnRead ? { playback: true } : {}),
})

/** @description Builds the videos collection. */
export const buildVideosCollection = (
	service: VideoService,
	enabled: boolean,
): CollectionConfig => {
	const collection: CollectionConfig = {
		slug: service.collectionSlug,
		admin: {
			defaultColumns: enabled
				? ['thumbnail', 'title', 'status', 'duration', 'updatedAt']
				: ['title', 'status', 'updatedAt'],
			group: service.options.collection?.adminGroup,
			useAsTitle: 'title',
			...(enabled
				? {
						components: {
							beforeListTable: [
								{ clientProps: adminClientProps(service), path: `${PKG}/client#ListUploader` },
							],
						},
					}
				: {}),
		},
		endpoints: enabled ? buildEndpoints(service) : [],
		fields: buildFields(service, enabled),
		hooks: enabled
			? {
					afterChange: [afterChangeHook(service)],
					afterDelete: [afterDeleteHook(service)],
					beforeChange: [beforeChangeHook(service)],
				}
			: {},
		labels: {
			plural: l('payload-video-streaming:collectionPlural'),
			singular: l('payload-video-streaming:collectionSingular'),
		},
		timestamps: true,
		versions: false,
	}

	const forced = forcedSelect(service, enabled)
	const compat: Record<string, unknown> = collection
	if (payloadMajorVersion() === 3) {
		// Payload 3: static `forceSelect` (an unknown function-valued `select` key would leak to the client config)
		compat.forceSelect = forced
	} else {
		// Payload 4: `select` function (replaces forceSelect). Leave exclusion-style selects untouched.
		compat.select = ({ select }: { select?: Record<string, unknown> }) =>
			!select || Object.values(select).some((v) => v === false)
				? undefined
				: { ...select, ...forced }
	}

	return collection
}
