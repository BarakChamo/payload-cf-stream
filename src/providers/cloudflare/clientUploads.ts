import { nonEmpty } from '../guards.js'
import { ignoreError, networkErrorDetail, toBlob } from '../http.js'
import {
	BASIC_UPLOAD_MAX_BYTES,
	StreamClientBase,
	toStreamError,
	UPLOAD_MAX_DURATION_SECONDS,
} from './clientBase.js'
import { CloudflareStreamError } from './errors.js'
import { encodeTusMetadata, normalizeTusChunkSize } from './tus.js'
import type {
	CopyFromUrlRequest,
	DirectUploadRequest,
	DirectUploadResult,
	StreamVideo,
	StreamVideoSettings,
	TusUploadRequest,
	TusUploadResult,
} from './types.js'

/** @description Options of {@link StreamClient.uploadFile}. */
export type UploadFileOptions = {
	/** @description Tus chunk size for files over 200MB. */
	chunkSize?: number
	/**
	 * @description RFC3339 timestamp after which Cloudflare stops accepting the file (Cloudflare's
	 * default: 30 minutes).
	 */
	expiry?: string
	/**
	 * @description Filename sent with the file; also the video's `meta.name` unless `meta.name` is
	 * set.
	 */
	filename?: string
	/** @description A watermark profile applied while encoding. */
	watermark?: { uid: string }
} & StreamVideoSettings

/** @description `CopyFromUrlRequest` with its deprecated `url` alias readable as a plain field. */
type CopyFromUrlFields = Omit<CopyFromUrlRequest, 'input' | 'url'> & {
	input?: string
	url?: string
}

/**
 * @description Whether `meta` has keys besides `name` (tus `Upload-Metadata` carries only the
 * name).
 */
export const hasCustomMeta = (meta: Record<string, unknown> | undefined): boolean =>
	meta !== undefined && Object.keys(meta).some((key) => key !== 'name')

/** @description The optional settings of a direct upload, omitting the unset ones. */
const directUploadSettings = (options: UploadFileOptions): Partial<DirectUploadRequest> => ({
	...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
	...(nonEmpty(options.creator) === undefined ? {} : { creator: options.creator }),
	...(nonEmpty(options.expiry) === undefined ? {} : { expiry: options.expiry }),
	...(options.requireSignedURLs === undefined
		? {}
		: { requireSignedURLs: options.requireSignedURLs }),
	...(options.scheduledDeletion === undefined
		? {}
		: { scheduledDeletion: options.scheduledDeletion }),
	...(options.thumbnailTimestampPct === undefined
		? {}
		: { thumbnailTimestampPct: options.thumbnailTimestampPct }),
	...(options.watermark ? { watermark: options.watermark } : {}),
})

/** @description Uploads of the Cloudflare Stream REST client. */
export class StreamUploadClient extends StreamClientBase {
	// ---------------------------------------------------------------------------
	// Uploads
	// ---------------------------------------------------------------------------

	/** @description Creates a one-time URL for a basic (≤200MB) browser upload. */
	public async createDirectUpload(body: DirectUploadRequest): Promise<DirectUploadResult> {
		return this.request<DirectUploadResult>('/direct_upload', { json: body, method: 'POST' })
	}

	/**
	 * @description Creates a tus upload on behalf of an end user (`direct_user=true`) and returns the one-time
	 * upload URL. The client then PATCHes chunks to `location` without credentials.
	 */
	public async createTusUpload(input: TusUploadRequest): Promise<TusUploadResult> {
		if (!(input.uploadLength > 0)) {
			throw new Error('createTusUpload: uploadLength must be a positive number of bytes')
		}
		const headers: Record<string, string> = {
			'Tus-Resumable': '1.0.0',
			'Upload-Length': String(input.uploadLength),
		}
		const metadata = encodeTusMetadata({
			allowedorigins:
				input.allowedOrigins !== undefined && input.allowedOrigins.length > 0
					? input.allowedOrigins.join(',')
					: undefined,
			expiry: input.expiry,
			maxdurationseconds: input.maxDurationSeconds,
			name: input.name,
			requiresignedurls: input.requireSignedURLs === true,
			scheduleddeletion: input.scheduledDeletion ?? undefined,
			thumbnailtimestamppct: input.thumbnailTimestampPct,
			watermark: input.watermarkUID,
		})
		if (metadata) {
			headers['Upload-Metadata'] = metadata
		}
		const creator = nonEmpty(input.creator)
		if (creator !== undefined) {
			headers['Upload-Creator'] = creator
		}
		const response = await this.request('', {
			headers,
			method: 'POST',
			query: { direct_user: true },
			raw: true,
		})
		const location = nonEmpty(response.headers.get('location'))
		const uid = nonEmpty(response.headers.get('stream-media-id'))
		await response.body?.cancel().catch(ignoreError)
		if (location === undefined || uid === undefined) {
			throw new CloudflareStreamError(
				'Cloudflare Stream did not return Location / stream-media-id headers for the tus upload',
				response.status,
			)
		}
		return { location, uid }
	}

	/** @description Asks Cloudflare to fetch a video from a public URL. */
	public async uploadFromUrl(request: CopyFromUrlRequest): Promise<StreamVideo> {
		const fields: CopyFromUrlFields = request
		const { input, url, ...rest } = fields
		return this.request<StreamVideo>('/copy', {
			json: { ...rest, input: input ?? url },
			method: 'POST',
		})
	}

	/**
	 * @description Uploads a file from the server. Every setting is part of the upload's creation, so
	 * the video never exists without them (e.g. briefly public before `requireSignedURLs` is set):
	 *
	 * - Files ≤200MB: a one-time direct upload (`POST /direct_upload`), then the file as a multipart
	 *   POST to its URL;
	 * - Bigger files: tus, with the settings in `Upload-Metadata`. Custom `meta` keys besides `name`
	 *   can't go there, so they're set right after the tus upload is created, before any bytes are
	 *   sent.
	 *
	 * Without `maxDurationSeconds`, Cloudflare's maximum ({@link UPLOAD_MAX_DURATION_SECONDS}) is
	 * reserved until the file arrives.
	 */
	public async uploadFile(
		file: Blob | Uint8Array,
		options: UploadFileOptions = {},
	): Promise<StreamVideo> {
		const blob = toBlob(file)
		const metaName = options.meta?.name
		const name =
			options.filename ?? (typeof metaName === 'string' ? metaName : undefined) ?? 'upload'
		const meta: Record<string, unknown> = { ...options.meta, name: metaName ?? name }
		const maxDurationSeconds = options.maxDurationSeconds ?? UPLOAD_MAX_DURATION_SECONDS
		return blob.size > BASIC_UPLOAD_MAX_BYTES
			? this.uploadFileTus(blob, meta, maxDurationSeconds, options)
			: this.uploadFileDirect(blob, meta, maxDurationSeconds, options)
	}

	/** @description Uploads a blob to a tus endpoint in Cloudflare-compatible chunks. */
	public async tusPatchAll(location: string, blob: Blob, chunkSize?: number): Promise<void> {
		const size = normalizeTusChunkSize(chunkSize)
		let offset = 0
		while (offset < blob.size) {
			const chunk = blob.slice(offset, Math.min(offset + size, blob.size))
			const response = await this.fetchImpl(location, {
				body: chunk,
				headers: {
					'Content-Type': 'application/offset+octet-stream',
					'Tus-Resumable': '1.0.0',
					'Upload-Offset': String(offset),
				},
				method: 'PATCH',
			})
			if (!response.ok) {
				throw await toStreamError(response)
			}
			const next = Number(response.headers.get('upload-offset'))
			await response.body?.cancel().catch(ignoreError)
			offset = Number.isFinite(next) && next > offset ? next : offset + chunk.size
		}
	}

	public async getVideo(uid: string): Promise<StreamVideo> {
		return this.request<StreamVideo>(`/${encodeURIComponent(uid)}`)
	}

	public async updateVideo(uid: string, settings: StreamVideoSettings): Promise<StreamVideo> {
		return this.request<StreamVideo>(`/${encodeURIComponent(uid)}`, {
			json: settings,
			method: 'POST',
		})
	}

	/** @description Deletes a video. Resolves `false` if the video did not exist. */
	public async deleteVideo(uid: string): Promise<boolean> {
		try {
			await this.request(`/${encodeURIComponent(uid)}`, { method: 'DELETE' })
			return true
		} catch (error) {
			if (error instanceof CloudflareStreamError && error.isNotFound) {
				return false
			}
			throw error
		}
	}

	private async uploadFileTus(
		blob: Blob,
		meta: Record<string, unknown>,
		maxDurationSeconds: number,
		options: UploadFileOptions,
	): Promise<StreamVideo> {
		const { location, uid } = await this.createTusUpload({
			allowedOrigins: options.allowedOrigins,
			creator: options.creator,
			expiry: options.expiry,
			maxDurationSeconds,
			name: String(meta.name),
			requireSignedURLs: options.requireSignedURLs,
			scheduledDeletion: options.scheduledDeletion,
			thumbnailTimestampPct: options.thumbnailTimestampPct,
			uploadLength: blob.size,
			watermarkUID: options.watermark?.uid,
		})
		if (hasCustomMeta(meta)) {
			await this.updateVideo(uid, { meta }).catch(async (error: unknown) => {
				await this.deleteVideo(uid).catch(ignoreError)
				throw error
			})
		}
		await this.tusPatchAll(location, blob, options.chunkSize)
		return this.getVideo(uid)
	}

	private async uploadFileDirect(
		blob: Blob,
		meta: Record<string, unknown>,
		maxDurationSeconds: number,
		options: UploadFileOptions,
	): Promise<StreamVideo> {
		const direct = await this.createDirectUpload({
			maxDurationSeconds,
			meta,
			...directUploadSettings(options),
		})
		const form = new FormData()
		// Cloudflare replaces `meta.name` with the uploaded file's name, so the part is named after the video.
		form.append('file', blob, String(meta.name))
		let response: Response
		try {
			// The one-time URL needs no credentials. Not retried: it's a POST of the whole file.
			response = await this.fetchImpl(direct.uploadURL, { body: form, method: 'POST' })
		} catch (error) {
			await this.deleteVideo(direct.uid).catch(ignoreError)
			throw new CloudflareStreamError(
				`Could not upload the file to Cloudflare Stream: ${networkErrorDetail(error)}`,
				0,
			)
		}
		if (!response.ok) {
			const error = await toStreamError(response)
			// Don't leave the pending video (and its storage reservation) behind.
			await this.deleteVideo(direct.uid).catch(ignoreError)
			throw error
		}
		await response.body?.cancel().catch(ignoreError)
		return this.getVideo(direct.uid)
	}
}
