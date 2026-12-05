import type { Endpoint } from 'payload'

import type { VideoService } from '../service.js'
import { captionEndpoints } from './captions.js'
import { audioEndpoints, downloadEndpoints } from './media.js'
import { providerEndpoints, signedEndpoints, webhookStatusEndpoint } from './system.js'
import { uploadEndpoints } from './uploads.js'
import { statsEndpoints, videoEndpoints } from './video.js'

/** @description The collection's REST endpoints, in matching order (static paths before `/:id`). */
export const buildEndpoints = (service: VideoService): Endpoint[] => {
	const { createUpload, importFromUrl, syncPending, watermarks } = uploadEndpoints(service)
	const { captionSource, storyboard, webhook } = signedEndpoints(service)
	const { playback, posterChoices, sync } = videoEndpoints(service)
	const { libraryStats, videoStats } = statsEndpoints(service)
	const statsEnabled = service.options.stats.enabled

	return [
		createUpload,
		importFromUrl,
		...(service.options.watermarks ? [watermarks] : []),
		syncPending,
		webhook,
		webhookStatusEndpoint(service),
		...(statsEnabled ? [libraryStats] : []),
		storyboard,
		captionSource,
		...providerEndpoints(service),
		playback,
		posterChoices,
		...(statsEnabled ? [videoStats] : []),
		sync,
		...captionEndpoints(service),
		...(service.options.audioTracks.enabled ? audioEndpoints(service) : []),
		...downloadEndpoints(service),
	]
}
