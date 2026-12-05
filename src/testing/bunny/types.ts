import type { BunnyStreamOptions } from '../../providers/bunny/options.js'
import type { BunnyVideo } from '../../providers/bunny/types.js'
import type { FakeServerOptions } from '../types.js'

export type FakeBunnyStreamOptions = {
	apiKey?: string
	cdnTokenKey?: string
	embedTokenKey?: string
	libraryId?: string
	/**
	 * @description Largest `itemsPerPage` the list endpoint honours (Bunny: 1000). Lower it to test
	 * pagination.
	 */
	maxItemsPerPage?: number
	readOnlyApiKey?: string
} & FakeServerOptions

/** @description The options `bunnyStream()` needs to talk to a fake running at `url`. */
export type FakeBunnyProviderOptions = Pick<
	BunnyStreamOptions,
	| 'apiBaseUrl'
	| 'apiKey'
	| 'cdnHostname'
	| 'cdnTokenKey'
	| 'embedBaseUrl'
	| 'embedTokenKey'
	| 'libraryId'
	| 'webhookSecret'
>

/** @description Library settings, which Bunny manages per library (not per video). */
export interface FakeBunnyLibrary {
	/** @description `EnableMP4Fallback`: videos finished from now on get `play_{height}p.mp4` files. */
	mp4Fallback: boolean
	/** @description The player's attention heatmap (`/videos/{id}/heatmap` is empty when off). */
	heatmap: boolean
	/** @description Embed view and CDN token authentication. */
	tokenAuth: boolean
	/** @description Where finished/failed notifications go (`WebhookUrl`). */
	webhookUrl: null | string
	/** @description Key that signs webhooks; Bunny uses the library's Read-Only API key. */
	webhookSecret: string
}

export type FakeVideo = BunnyVideo & {
	captionFiles: Map<string, string>
	/** @description The image URL last set as the thumbnail, if any. */
	customThumbnailUrl?: string
	/** @description What the current thumbnail was copied from: `thumbnail_N.jpg` or an image URL. */
	thumbnailSource?: string
	upload?: { length: number; offset: number }
}

/** @description The keys and resolved options of a fake. */
export interface BunnyFakeSettings {
	apiKey: string
	autoProcess: boolean
	cdnTokenKey: string
	embedTokenKey: string
	hlsFixtureDir?: string
	libraryId: string
	maxItemsPerPage: number
	port: number
	processingDelayMs: number
	publicUrl?: string
	readOnlyApiKey: string
}
