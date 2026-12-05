/**
 * @description Upload and update requests of {@link CloudflareStreamProvider}: every setting is
 * sent when the upload is created.
 */
import type {
	AssetPatch,
	DirectUpload,
	ImportInput,
	ServerUploadInput,
	UploadInput,
	WatermarkInput,
} from '../../core/provider.js'
import { isSetNumber, nonEmpty } from '../guards.js'
import { ignoreError } from '../http.js'
import type { StreamClient } from './client.js'
import { hasCustomMeta } from './client.js'
import { CloudflareStreamError } from './errors.js'
import { secondsToPct } from './mapping.js'
import type { ResolvedCloudflareStreamOptions } from './options.js'
import type { StreamVideo, StreamVideoSettings } from './types.js'

export interface CloudflareContext {
	client: StreamClient
	options: ResolvedCloudflareStreamOptions
}

const isoSeconds = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/u, 'Z')

const minutesFromNow = (minutes: number): string =>
	isoSeconds(new Date(Date.now() + minutes * 60_000))

const scheduledDeletion = (options: ResolvedCloudflareStreamOptions): string | undefined => {
	const days = options.upload.scheduledDeletionDays
	return isSetNumber(days) ? isoSeconds(new Date(Date.now() + days * 86_400_000)) : undefined
}

/**
 * @description The watermark profile for a new video: the chosen one, none (`null`), or
 * `upload.watermarkUID`.
 */
const watermarkUid = (
	options: ResolvedCloudflareStreamOptions,
	watermark: null | undefined | WatermarkInput,
): string | undefined => {
	if (watermark === null) {
		return undefined
	}
	if (watermark !== undefined && nonEmpty(watermark.profileId) === undefined) {
		throw new CloudflareStreamError('cloudflare: the watermark has no Cloudflare profile yet', 400)
	}
	return watermark?.profileId ?? options.upload.watermarkUID
}

/** @description `{ watermark: { uid } }` when a profile applies, else nothing. */
const watermarkField = (uid: string | undefined): { watermark?: { uid: string } } => {
	const value = nonEmpty(uid)
	return value === undefined ? {} : { watermark: { uid: value } }
}

const allowedOrigins = (
	options: ResolvedCloudflareStreamOptions,
	requested: string[] | undefined,
): string[] | undefined => {
	const origins = requested ?? options.upload.allowedOrigins
	return origins.length > 0 ? origins : undefined
}

export const createDirectUpload = async (
	{ client, options }: CloudflareContext,
	input: UploadInput,
): Promise<DirectUpload> => {
	const { upload } = options
	const maxDurationSeconds = Math.min(
		input.maxDurationSeconds ?? upload.maxDurationSeconds,
		upload.maxDurationSeconds,
	)
	const expiry = minutesFromNow(upload.expiryMinutes)
	const origins = allowedOrigins(options, input.allowedOrigins)
	const watermarkUID = watermarkUid(options, input.watermark)
	if (input.size > upload.directUploadMaxBytes) {
		const tus = await client.createTusUpload({
			allowedOrigins: origins,
			creator: input.creator,
			expiry,
			maxDurationSeconds,
			name: input.title,
			requireSignedURLs: input.signedPlayback,
			scheduledDeletion: scheduledDeletion(options),
			uploadLength: input.size,
			watermarkUID,
		})
		// Tus metadata carries only the name; other meta is set on the (still empty) video right away.
		const meta = { ...input.meta, name: input.title }
		if (hasCustomMeta(meta)) {
			await client.updateVideo(tus.uid, { meta }).catch(async (error: unknown) => {
				await client.deleteVideo(tus.uid).catch(ignoreError)
				throw error
			})
		}
		return {
			chunkSize: upload.tusChunkSize,
			protocol: 'tus',
			ref: { assetId: tus.uid },
			uploadUrl: tus.location,
		}
	}
	const direct = await client.createDirectUpload({
		allowedOrigins: origins,
		creator: input.creator,
		expiry,
		maxDurationSeconds,
		meta: { ...input.meta, name: input.title },
		requireSignedURLs: input.signedPlayback,
		scheduledDeletion: scheduledDeletion(options),
		...watermarkField(watermarkUID),
	})
	// Cloudflare renames the video after the uploaded file, so the file carries the title.
	return {
		fileName: input.title,
		protocol: 'post',
		ref: { assetId: direct.uid },
		url: direct.uploadURL,
	}
}

export const importFromUrl = async (
	{ client, options }: CloudflareContext,
	input: ImportInput,
): Promise<StreamVideo> => {
	const watermarkUID = watermarkUid(options, input.watermark)
	return client.uploadFromUrl({
		allowedOrigins: allowedOrigins(options, input.allowedOrigins),
		creator: input.creator,
		meta: { ...input.meta, name: input.title },
		requireSignedURLs: input.signedPlayback,
		scheduledDeletion: scheduledDeletion(options),
		input: input.url,
		...watermarkField(watermarkUID),
	})
}

export const uploadFile = async (
	{ client, options }: CloudflareContext,
	input: ServerUploadInput,
): Promise<StreamVideo> => {
	const { upload } = options
	const watermarkUID = watermarkUid(options, input.watermark)
	// Every setting is sent when the upload is created (see StreamClient.uploadFile).
	return client.uploadFile(input.file, {
		allowedOrigins: allowedOrigins(options, input.allowedOrigins),
		chunkSize: upload.tusChunkSize,
		creator: input.creator,
		expiry: minutesFromNow(upload.expiryMinutes),
		filename: input.filename,
		maxDurationSeconds: upload.maxDurationSeconds,
		meta: { ...input.meta, name: input.title },
		requireSignedURLs: input.signedPlayback,
		scheduledDeletion: scheduledDeletion(options),
		...watermarkField(watermarkUID),
	})
}

/** @description Cloudflare stores the poster position as a fraction of the duration. */
const thumbnailPct = async (
	client: StreamClient,
	uid: string,
	seconds: number,
	knownDuration: null | number | undefined,
): Promise<null | number> => {
	let duration = knownDuration
	if (!isSetNumber(duration) || duration <= 0) {
		const video = await client.getVideo(uid)
		duration = typeof video.duration === 'number' ? video.duration : null
	}
	return secondsToPct(seconds, duration)
}

/** @description The video settings an asset patch changes (empty: nothing to send). */
export const patchSettings = async (
	client: StreamClient,
	uid: string,
	patch: AssetPatch,
	context: { duration?: null | number },
): Promise<StreamVideoSettings> => {
	const settings: StreamVideoSettings = {}
	if (patch.signedPlayback !== undefined) {
		settings.requireSignedURLs = patch.signedPlayback
	}
	if (patch.allowedOrigins !== undefined) {
		settings.allowedOrigins = patch.allowedOrigins
	}
	if (patch.thumbnailTime === null) {
		// Cleared: Cloudflare's default poster is the first frame (`thumbnailTimestampPct` 0).
		settings.thumbnailTimestampPct = 0
	} else if (patch.thumbnailTime !== undefined) {
		const pct = await thumbnailPct(client, uid, patch.thumbnailTime, context.duration)
		if (pct !== null) {
			settings.thumbnailTimestampPct = pct
		}
	}
	if (patch.title !== undefined || patch.meta !== undefined) {
		settings.meta = { ...patch.meta, name: patch.title }
	}
	return settings
}
