import { toBodyBytes } from '../http.js'
import { BunnyStreamClientBase } from './clientBase.js'
import { BunnyStreamError } from './errors.js'
import type {
	BunnyAddCaptionRequest,
	BunnyCreateVideoRequest,
	BunnyFetchVideoRequest,
	BunnyHeatmap,
	BunnyStatistics,
	BunnyStatusModel,
	BunnyTranscribeRequest,
	BunnyUpdateVideoRequest,
	BunnyVideo,
	BunnyVideoList,
} from './types.js'

export { BUNNY_API_BASE_URL } from './clientBase.js'
export type { BunnyStreamClientOptions } from './clientBase.js'
export { BunnyStreamError } from './errors.js'

const toBase64 = async (value: Blob | string): Promise<string> =>
	typeof value === 'string'
		? Buffer.from(value, 'utf8').toString('base64')
		: Buffer.from(await value.arrayBuffer()).toString('base64')

/**
 * @description Minimal, dependency-free client for the Bunny Stream API of one video library. The
 * transport lives in the class it extends (`clientBase.ts`).
 *
 * @see https://bunny.net/docs/stream/
 */
export class BunnyStreamClient extends BunnyStreamClientBase {
	// ---------------------------------------------------------------------------
	// Videos
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates an empty video (`POST /videos`); upload the file with tus or
	 * `uploadVideo`.
	 */
	public async createVideo(input: BunnyCreateVideoRequest): Promise<BunnyVideo> {
		return this.request<BunnyVideo>('', { json: input, method: 'POST' })
	}

	public async getVideo(videoId: string): Promise<BunnyVideo> {
		return this.request<BunnyVideo>(`/${encodeURIComponent(videoId)}`)
	}

	public async listVideos(
		query: {
			collection?: string
			itemsPerPage?: number
			orderBy?: string
			page?: number
			search?: string
		} = {},
	): Promise<BunnyVideoList> {
		return this.request<BunnyVideoList>('', { query })
	}

	/** @description Updates title, collection and meta tags (`POST /videos/{id}`). */
	public async updateVideo(
		videoId: string,
		input: BunnyUpdateVideoRequest,
	): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}`, {
			json: input,
			method: 'POST',
		})
	}

	/** @description Deletes a video. Resolves when it is already gone. */
	public async deleteVideo(videoId: string): Promise<void> {
		try {
			await this.request(`/${encodeURIComponent(videoId)}`, { method: 'DELETE' })
		} catch (error) {
			if (error instanceof BunnyStreamError && error.isNotFound) {
				return
			}
			throw error
		}
	}

	/**
	 * @description Uploads the file of a created video in one request (`PUT /videos/{id}`, raw
	 * bytes).
	 */
	public async uploadVideo(videoId: string, file: Blob | Uint8Array): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}`, {
			body: file instanceof Blob ? file : toBodyBytes(file),
			headers: { 'content-type': 'application/octet-stream' },
			method: 'PUT',
		})
	}

	/**
	 * @description Has Bunny fetch a video from a URL (`POST /videos/fetch`). The documented response is a status
	 * model; the new video's id is returned when Bunny includes it (`id`, `guid` or `videoId`).
	 */
	public async fetchVideo(
		input: BunnyFetchVideoRequest,
		query: { collectionId?: string; thumbnailTime?: number } = {},
	): Promise<{ guid?: string } & BunnyStatusModel> {
		// Provider JSON: an empty body resolves `undefined`.
		const result = await this.request<undefined | (Record<string, unknown> & BunnyStatusModel)>(
			'/fetch',
			{ json: input, method: 'POST', query },
		)
		const guid = [result?.guid, result?.id, result?.videoId].find(
			(v): v is string => typeof v === 'string' && v.length > 0,
		)
		return { ...result, ...(guid === undefined ? {} : { guid }) }
	}

	/**
	 * @description Sets the thumbnail from one of the generated ones (`thumbnail_1.jpg`…) or an image
	 * URL.
	 */
	public async setThumbnail(videoId: string, thumbnailUrl: string): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}/thumbnail`, {
			method: 'POST',
			query: { thumbnailUrl },
		})
	}

	// ---------------------------------------------------------------------------
	// Statistics
	// ---------------------------------------------------------------------------

	/**
	 * @description Views and watch time of the library, or of one video (`videoGuid`), by UTC day or
	 * hour.
	 */
	public async getStatistics(query: {
		dateFrom: string
		dateTo: string
		hourly: boolean
		videoGuid?: string
	}): Promise<BunnyStatistics> {
		return this.request<BunnyStatistics>('/statistics', { library: true, query })
	}

	/**
	 * @description A video's attention heatmap (segment index → 0–100, the most-watched segment is
	 * 100).
	 */
	public async getHeatmap(videoId: string): Promise<BunnyHeatmap> {
		return this.request<BunnyHeatmap>(`/${encodeURIComponent(videoId)}/heatmap`)
	}

	// ---------------------------------------------------------------------------
	// Captions
	// ---------------------------------------------------------------------------

	/** @description Adds (or replaces) a caption track from a WebVTT/SRT file, sent base64-encoded. */
	public async addCaption(
		videoId: string,
		srclang: string,
		file: Blob | string,
		label?: string,
	): Promise<BunnyStatusModel> {
		const body: BunnyAddCaptionRequest = {
			captionsFile: await toBase64(file),
			label: label ?? srclang,
			srclang,
		}
		return this.request<BunnyStatusModel>(
			`/${encodeURIComponent(videoId)}/captions/${encodeURIComponent(srclang)}`,
			{
				json: body,
				method: 'POST',
			},
		)
	}

	public async deleteCaption(videoId: string, srclang: string): Promise<void> {
		try {
			await this.request(
				`/${encodeURIComponent(videoId)}/captions/${encodeURIComponent(srclang)}`,
				{ method: 'DELETE' },
			)
		} catch (error) {
			if (error instanceof BunnyStreamError && error.isNotFound) {
				return
			}
			throw error
		}
	}

	/** @description Starts AI transcription into caption tracks. */
	public async transcribe(
		videoId: string,
		settings: BunnyTranscribeRequest,
		{ force = false } = {},
	): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}/transcribe`, {
			json: settings,
			method: 'POST',
			query: force ? { force: true } : {},
		})
	}
}
