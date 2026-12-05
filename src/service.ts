import type { Payload } from 'payload'

import { ServiceStats } from './service/serviceStats.js'
import { PKG, SERVICE_KEY } from './service/shared.js'

export {
	assetToDocData,
	matchesAllowedType,
	SERVICE_KEY,
	SKIP_SYNC_CONTEXT_KEY,
	storedPoster,
} from './service/shared.js'

/** @description Server-side API for the plugin. Retrieve it with `getVideo(payload)`. */
export class VideoService extends ServiceStats {
	protected get self(): VideoService {
		return this
	}
}

/** @description Whether a value is a `VideoService` (duck-typed, see `getVideo`). */
const isVideoService = (value: unknown): value is VideoService =>
	typeof value === 'object' &&
	value !== null &&
	'getPlayback' in value &&
	typeof value.getPlayback === 'function'

/** @description Returns the plugin's server-side API for a Payload instance. */
export const getVideo = (payload: Payload): VideoService => {
	const service = (payload.config.custom as Record<string, unknown> | undefined)?.[SERVICE_KEY]
	// Duck-typed (not instanceof) so it survives duplicated module instances in bundlers.
	if (!isVideoService(service)) {
		throw new Error(`[${PKG}] plugin is not installed (or is disabled) on this Payload config`)
	}
	service.attach(payload)
	return service
}
