/** @description Resolved options and operation results (see `../types.ts`). */
import type { PayloadRequest, TaskConfig } from 'payload'

import type { DirectUpload, VideoProvider, WebhookSetup } from '../core/provider.js'
import type { StatsAdminSection, StatsRangeName } from '../core/stats.js'
import type { ResolvedModeration, ResolvedOwnership } from './hooks.js'
import type { VideoPluginOptions } from './pluginOptions.js'

/** @description The settings of `watermarks`, resolved. */
export type ResolvedWatermarks = { slug: string } & Omit<
	Extract<VideoPluginOptions['watermarks'], object>,
	'slug'
>

export interface ResolvedVideoOptions {
	access: NonNullable<VideoPluginOptions['access']>
	audioTracks: {
		enabled: boolean
		sourceCollection?: string
		sourceUrl?: Exclude<VideoPluginOptions['audioTracks'], false | undefined>['sourceUrl']
	}
	collection: VideoPluginOptions['collection']
	collectionSlug: string
	defaultProvider?: string
	deleteFromProvider: boolean
	hooks: NonNullable<VideoPluginOptions['hooks']>
	moderation?: ResolvedModeration
	ownership?: ResolvedOwnership
	poster: { imageCollection?: string }
	stats: {
		admin: false | { collapsed: boolean; sections: StatsAdminSection[] }
		cacheSeconds: number
		defaultRange: StatsRangeName
		enabled: boolean
		providers?: string[]
	}
	playback: {
		coverDuration: { factor: number; marginSeconds: number } | false
		expiresIn: number
		/** @description Longest token lifetime every configured provider accepts. */
		maxTokenTtlSeconds: number
		embedded: boolean
		embeddedFields: string[]
		populateOnRead: boolean
	}
	orphans: {
		creator?: false | string
		olderThanDays: number
		task?: {
			autoRun: boolean
			cron?: string
			dryRun: boolean
			queue: string
			schedule?: TaskConfig['schedule']
			slug: string
		}
	}
	providers: VideoProvider[]
	syncPendingTask?: {
		autoRun: boolean
		batchSize: number
		cron?: string
		queue: string
		schedule?: TaskConfig['schedule']
		slug: string
	}
	upload: {
		allowedTypes?: string[]
		creator?: (req: PayloadRequest) => string | undefined
		maxDurationSeconds?: number
		maxFileSize?: number
		signedPlayback: boolean
		thumbnailTime?: number
		validate?: NonNullable<VideoPluginOptions['upload']>['validate']
	}
	watermarks?: ResolvedWatermarks
}

/** @description Result of `syncPending()` / `POST /sync-pending`. */
export interface SyncPendingResult {
	/** @description Documents that were checked against their provider. */
	checked: number
	/** @description Documents whose refresh failed (logged; retried on the next run). */
	failed: number
	/** @description Documents whose asset no longer exists at the provider (marked as `error`). */
	missing: number
}

/** @description Result of `adoptExisting()`. */
export interface AdoptExistingResult {
	/** @description Documents created for assets that weren't tracked yet. */
	created: number
	/** @description Assets that already had a document. */
	skipped: number
}

/** @description A provider video found by `cleanupOrphans()`. */
export interface OrphanVideo {
	assetId: string
	/** @description ISO timestamp. */
	createdAt: null | string
	creator: null | string
	/** @description Why deleting it failed (it's tried again on the next run). */
	deleteError?: string
	/** @description True once deleted (only with `dryRun: false`). */
	deleted: boolean
	/** @description Seconds. */
	duration: null | number
	provider: string
	/**
	 * @description `unreferenced`: no document references it. `failedDelete`: its document was
	 * deleted, but deleting the video at the provider failed then. These are included whatever their
	 * age or creator.
	 */
	reason: 'failedDelete' | 'unreferenced'
	/** @description Bytes, when the provider reports it. */
	size: null | number
	status: null | string
	title: null | string
}

/** @description Result of `cleanupOrphans()`. */
export interface CleanupOrphansResult {
	/** @description The creator filter used; null when every video was considered. */
	creator: null | string
	/** @description Orphans deleted (0 in a dry run). */
	deleted: number
	/** @description True when nothing was deleted (the default). */
	dryRun: boolean
	/** @description Orphans whose delete failed. */
	failed: number
	olderThanDays: number
	/** @description What would be deleted (dry run), or what was. */
	orphans: OrphanVideo[]
	/** @description Providers that were checked. */
	providers: string[]
	/**
	 * @description Unreferenced videos skipped because they're newer than `olderThanDays` (or have no
	 * creation date).
	 */
	recent: number
	/** @description Provider videos listed (that match the creator filter). */
	scanned: number
}

/** @description Result of `createUpload()` / `POST /upload`. */
export interface CreateUploadResult {
	/**
	 * @description The provider's asset id, when it exists already (not for Mux until the upload
	 * completes).
	 */
	assetId?: string
	/** @description Payload document id. */
	id: number | string
	provider: string
	/** @description Where and how the browser sends the file. */
	upload: DirectUpload
}

/** @description The latest webhook delivery and rejection a server saw for a provider. */
export interface WebhookHealth {
	/**
	 * @description The last accepted delivery; `matched` is false when it was about a video this site
	 * doesn't track.
	 */
	lastDelivery?: { at: string; matched: boolean }
	/** @description The last refused delivery (bad signature, stale or malformed). */
	lastRejection?: { at: string; reason: string; status: number }
}

/** @description Result of `webhookStatus()` / `GET /webhooks`, one entry per provider. */
export type WebhookStatus = {
	/** @description A webhook secret is set, so deliveries are verified and applied. */
	configured: boolean
	label: string
	provider: string
	/** @description How to register the URL and where the secret comes from. */
	setup?: WebhookSetup
	/** @description The provider can send webhooks. */
	supported: boolean
	/** @description The endpoint to register with the provider (absolute when `serverURL` is set). */
	url: string
} & WebhookHealth
