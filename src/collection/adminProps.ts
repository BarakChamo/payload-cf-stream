import type { ClientProviderInfo } from '../core/provider.js'
import { clientProviderInfo } from '../core/provider.js'
import type { VideoService } from '../service.js'

export const PKG = 'payload-video-streaming'

export const readOnly = { readOnly: true } as const

/** @description What `adminClientProps` hands the admin components. */
export interface AdminClientProps {
	collectionSlug: string
	defaultProvider?: string
	providers: ClientProviderInfo[]
	watermarks: boolean
}

/**
 * @description Props the admin components need: the collection and what each configured provider
 * supports.
 */
export const adminClientProps = (service: VideoService): AdminClientProps => ({
	collectionSlug: service.collectionSlug,
	defaultProvider: service.providers.defaultId,
	// Uploaders offer a watermark choice (for providers that support watermarks).
	watermarks: Boolean(service.options.watermarks),
	// The admin sees stats and audio tracks only where they're served (plugin options), not just where the provider has them.
	providers: service.providers.all.map((p) => {
		const info = clientProviderInfo(p)
		return {
			...info,
			capabilities: {
				...info.capabilities,
				audioTracks: service.audioTracksEnabled(p)
					? info.capabilities.audioTracks
					: (false as const),
				stats: service.statsEnabled(p) ? info.capabilities.stats : (false as const),
			},
		}
	}),
})
