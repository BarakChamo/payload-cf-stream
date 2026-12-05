/** @description Mapping of `payload-cf-stream` documents onto this plugin's schema. */
import type { VideoStatus } from '../core/status.js'
import { isVideoStatus } from '../core/status.js'
import { cloudflareStatus } from '../providers/cloudflare/mapping.js'
import type { VideoDoc } from '../types.js'
import { isNonEmptyString, isRecord } from '../utils/guards.js'

/** @description A document as `payload-cf-stream` stored it. */
export interface LegacyCfStreamDoc {
	allowedOrigins?: null | string[]
	captions?:
		| null
		| {
				generated?: boolean | null
				id?: null | string
				label?: null | string
				language: string
				status?: null | string
		  }[]
	cloudflare?: null | Record<string, unknown>
	creator?: null | string
	downloads?: null | {
		audio?: null | string
		audioPercent?: null | number
		mp4?: null | string
		mp4Percent?: null | number
	}
	duration?: null | number
	encodingProgress?: null | number
	error?: null | { code?: null | string; message?: null | string }
	height?: null | number
	id: number | string
	lastSyncedAt?: null | string
	meta?: null | Record<string, unknown>
	readyAt?: null | string
	readyToStream?: boolean | null
	replacedStreamUID?: null | string
	requireSignedURLs?: boolean | null
	size?: null | number
	status?: null | string
	streamUID?: null | string
	thumbnailTimestampPct?: null | number
	title?: null | string
	uploadedAt?: null | string
	width?: null | number
}

const legacyStatus = (doc: LegacyCfStreamDoc): null | VideoStatus => {
	if (isVideoStatus(doc.status)) {
		return doc.status
	}
	if (isNonEmptyString(doc.status)) {
		return cloudflareStatus(doc.status)
	}
	// In place on a database whose status column was already converted: fall back to the raw payload.
	const rawStatus = doc.cloudflare?.status
	const state = isRecord(rawStatus) ? rawStatus.state : undefined
	return isNonEmptyString(state) ? cloudflareStatus(state) : null
}

const neutralProgressStatus = (status: null | string | undefined): null | string =>
	status === 'inprogress' ? 'processing' : (status ?? null)

/**
 * @description Fields that only differ in name or meaning between the two plugins (what an in-place
 * migration writes).
 */
export const mapCfStreamFields = (
	doc: LegacyCfStreamDoc,
	provider = 'cloudflare',
): Partial<VideoDoc> => {
	const pct = doc.thumbnailTimestampPct
	const duration = doc.duration
	return {
		assetId: doc.streamUID ?? null,
		progress: doc.encodingProgress ?? null,
		provider,
		providerData: doc.cloudflare ?? null,
		replacedAssetId: doc.replacedStreamUID ?? null,
		signedPlayback: Boolean(doc.requireSignedURLs),
		status: legacyStatus(doc),
		thumbnailTime:
			typeof pct === 'number' && typeof duration === 'number' && duration > 0
				? Math.round(pct * duration * 1000) / 1000
				: null,
	}
}

/** @description The captions and downloads of a legacy document, with progress states renamed. */
const mapProgressFields = (doc: LegacyCfStreamDoc): Partial<VideoDoc> => ({
	allowedOrigins: doc.allowedOrigins ?? [],
	captions: (doc.captions ?? []).map((c) => ({
		generated: Boolean(c.generated),
		label: c.label ?? null,
		language: c.language,
		status: neutralProgressStatus(c.status),
	})),
	creator: doc.creator ?? null,
	downloads: {
		audio: neutralProgressStatus(doc.downloads?.audio),
		audioPercent: doc.downloads?.audioPercent ?? null,
		mp4: neutralProgressStatus(doc.downloads?.mp4),
		mp4Percent: doc.downloads?.mp4Percent ?? null,
	},
})

/** @description The fields both plugins share under the same name (missing ones become null). */
const mapSharedFields = (doc: LegacyCfStreamDoc): Partial<VideoDoc> => ({
	duration: doc.duration ?? null,
	error: { code: doc.error?.code ?? null, message: doc.error?.message ?? null },
	height: doc.height ?? null,
	lastSyncedAt: doc.lastSyncedAt ?? null,
	meta: doc.meta ?? null,
	readyAt: doc.readyAt ?? null,
	readyToStream: Boolean(doc.readyToStream),
	size: doc.size ?? null,
	title: doc.title ?? null,
	uploadedAt: doc.uploadedAt ?? null,
	width: doc.width ?? null,
})

/** @description Maps a whole `payload-cf-stream` document to the new schema (what a copy writes). */
export const mapCfStreamDoc = (
	doc: LegacyCfStreamDoc,
	provider = 'cloudflare',
): Partial<VideoDoc> => ({
	...mapProgressFields(doc),
	...mapSharedFields(doc),
	...mapCfStreamFields(doc, provider),
})
