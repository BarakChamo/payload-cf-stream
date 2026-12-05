import type { PayloadRequest, Where } from 'payload'

import type { StatsOptions } from '../core/stats.js'
import type { VideoDoc } from '../types.js'
import type { DocData } from './shared.js'

export interface UploadRulesInput {
	doc?: VideoDoc
	filename?: string
	provider?: string
	req: PayloadRequest
	size?: number
	type?: string
	url?: string
}

export interface CreateUploadArgs {
	data?: DocData
	filename?: string
	id?: number | string
	maxDurationSeconds?: number
	/** @description The browser's origin, for providers that lock upload URLs to it. */
	origin?: string
	/** @description Provider id for new documents. Default: `defaultProvider`. */
	provider?: string
	/** @description The current request (pass it inside hooks/endpoints to share the transaction). */
	req?: PayloadRequest
	signedPlayback?: boolean
	size: number
	/**
	 * @description With `watermarks`: the watermark to burn in (its id), `null` for none, or undefined for
	 * `watermarks.default`. Ignored by providers without watermarks unless an id is given.
	 */
	watermark?: null | number | string
}

export interface ImportFromUrlArgs {
	data?: DocData
	provider?: string
	req?: PayloadRequest
	signedPlayback?: boolean
	url: string
	/** @description The watermark (see `createUpload`). */
	watermark?: null | number | string
}

export interface UploadFileArgs {
	data?: DocData
	file: Blob | Uint8Array
	filename?: string
	provider?: string
	req?: PayloadRequest
	signedPlayback?: boolean
	/** @description The watermark (see `createUpload`). */
	watermark?: null | number | string
}

export interface WatermarkChoices {
	default: null | number | string
	watermarks: { id: number | string; name: string }[]
}

export interface SyncPendingArgs {
	limit?: number
	req?: PayloadRequest
	/** @description Extra constraint, e.g. to limit the run to documents a user may update. */
	where?: Where
}

export interface AdoptExistingArgs {
	creator?: string
	provider?: string
	req?: PayloadRequest
}

export interface CleanupOrphansArgs {
	creator?: null | string
	dryRun?: boolean
	olderThanDays?: number
	provider?: string
	req?: PayloadRequest
}

export interface GetPlaybackOptions {
	downloadable?: boolean
	expiresIn?: number
	/**
	 * @description Only sign locally (never call a provider's signing API, e.g. Cloudflare's
	 * rate-limited /token).
	 */
	localSigningOnly?: boolean
	/** @description Provider-specific signing options, e.g. Cloudflare `accessRules`. */
	providerOptions?: Record<string, unknown>
	/**
	 * @description The current request: needed for URLs the plugin serves itself (generated
	 * storyboards).
	 */
	req?: PayloadRequest
	sign?: boolean
}

/** @description The query of a signed URL the plugin serves (storyboards, caption sources). */
export interface SignedUrlArgs {
	expires: string | undefined
	id: string
	sig: string | undefined
}

export interface AudioTrackInput {
	label: string
	language?: string
	source?: number | string
	url?: string
}

export interface AudioTrackPatch {
	default?: true
	label?: string
}

export type LibraryStatsOptions = { provider?: string } & StatsOptions
