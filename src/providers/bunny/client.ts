import { ProviderError } from '../../core/errors.js'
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

export const BUNNY_API_BASE_URL = 'https://video.bunnycdn.com'

export interface BunnyStreamClientOptions {
	/** @description Override the API base URL (tests, proxies). Default https://video.bunnycdn.com. */
	apiBaseUrl?: string
	/** @description The library's API key (Stream → library → API). */
	apiKey: string
	/** @description Custom fetch implementation. Defaults to global fetch. */
	fetch?: typeof fetch
	libraryId: number | string
	/** @description How many times to retry 429 / 5xx responses. Default 3. */
	maxRetries?: number
	/** @description Base delay for exponential backoff in ms. Default 500. */
	retryBaseDelayMs?: number
}

export class BunnyStreamError extends ProviderError {
	constructor(message: string, status: number, details: unknown[] = []) {
		super(message, { details, provider: 'bunny', status })
		this.name = 'BunnyStreamError'
	}
}

interface RequestOptions {
	body?: BodyInit | null
	headers?: Record<string, string>
	json?: unknown
	/** @description The path is relative to the library (`/library/{id}`), not to its videos. */
	library?: boolean
	method?: string
	query?: Record<string, boolean | number | string | undefined>
}

const sleep = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const toBase64 = async (value: Blob | string): Promise<string> =>
	typeof value === 'string'
		? Buffer.from(value, 'utf8').toString('base64')
		: Buffer.from(await value.arrayBuffer()).toString('base64')

/**
 * @description Minimal, dependency-free client for the Bunny Stream API of one video library.
 *
 * @see https://bunny.net/docs/stream/
 */
export class BunnyStreamClient {
	readonly apiBaseUrl: string
	readonly libraryId: string
	private readonly apiKey: string
	private readonly fetchImpl: typeof fetch
	private readonly maxRetries: number
	private readonly retryBaseDelayMs: number

	constructor(options: BunnyStreamClientOptions) {
		if (options.libraryId === undefined || options.libraryId === null || options.libraryId === '') {
			throw new Error('BunnyStreamClient: libraryId is required')
		}
		if (!options.apiKey) {
			throw new Error('BunnyStreamClient: apiKey is required')
		}
		this.libraryId = String(options.libraryId)
		this.apiKey = options.apiKey
		this.apiBaseUrl = (options.apiBaseUrl || BUNNY_API_BASE_URL).replace(/\/+$/, '')
		this.fetchImpl = options.fetch ?? (async (...args) => globalThis.fetch(...args))
		this.maxRetries = options.maxRetries ?? 3
		this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
	}

	/** @description Base URL of this library's endpoints. */
	get libraryUrl(): string {
		return `${this.apiBaseUrl}/library/${encodeURIComponent(this.libraryId)}`
	}

	/** @description Base URL of this library's video endpoints. */
	get videosUrl(): string {
		return `${this.libraryUrl}/videos`
	}

	// ---------------------------------------------------------------------------
	// Low-level request helper
	// ---------------------------------------------------------------------------

	async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const url = new URL(`${options.library ? this.libraryUrl : this.videosUrl}${path}`)
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (value !== undefined) {
				url.searchParams.set(key, String(value))
			}
		}
		const headers: Record<string, string> = {
			accept: 'application/json',
			AccessKey: this.apiKey,
			...options.headers,
		}
		let body = options.body
		if (options.json !== undefined) {
			headers['content-type'] = 'application/json'
			body = JSON.stringify(options.json)
		}
		const method = (options.method ?? 'GET').toUpperCase()
		// Network failures are retried only for idempotent requests (a retried POST could create duplicates).
		const idempotent = ['DELETE', 'GET', 'HEAD', 'PUT'].includes(method)
		let attempt = 0
		while (true) {
			let response: Response
			try {
				response = await this.fetchImpl(url, { body, headers, method })
			} catch (error) {
				if (idempotent && attempt < this.maxRetries) {
					attempt++
					await sleep(this.retryBaseDelayMs * 2 ** (attempt - 1))
					continue
				}
				const cause = error as Error & { cause?: { code?: string; message?: string } }
				const detail = cause.cause?.code ?? cause.cause?.message ?? cause.message
				throw new BunnyStreamError(
					`Could not reach the Bunny Stream API (${method} ${url.pathname}): ${detail}`,
					0,
				)
			}
			// Bunny publishes no rate limits; back off on 429 and 5xx anyway.
			if ((response.status === 429 || response.status >= 500) && attempt < this.maxRetries) {
				attempt++
				const retryAfter = Number(response.headers.get('retry-after'))
				const delay =
					Number.isFinite(retryAfter) && retryAfter > 0
						? Math.min(retryAfter * 1000, 30_000)
						: this.retryBaseDelayMs * 2 ** (attempt - 1)
				await response.body?.cancel().catch(() => {})
				await sleep(delay)
				continue
			}
			const text = await response.text()
			let parsed: unknown
			try {
				parsed = text ? JSON.parse(text) : undefined
			} catch {
				parsed = undefined
			}
			if (!response.ok) {
				const status = parsed as BunnyStatusModel | undefined
				const detail = status?.message ?? text.slice(0, 200)
				throw new BunnyStreamError(
					`Bunny Stream API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
					response.status,
					parsed === undefined ? [] : [parsed],
				)
			}
			const status = parsed as BunnyStatusModel | undefined
			if (status && typeof status === 'object' && status.success === false) {
				throw new BunnyStreamError(
					`Bunny Stream API error: ${status.message ?? 'request failed'}`,
					status.statusCode ?? 400,
					[status],
				)
			}
			return parsed as T
		}
	}

	// ---------------------------------------------------------------------------
	// Videos
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates an empty video (`POST /videos`); upload the file with tus or
	 * `uploadVideo`.
	 */
	async createVideo(input: BunnyCreateVideoRequest): Promise<BunnyVideo> {
		return this.request<BunnyVideo>('', { json: input, method: 'POST' })
	}

	async getVideo(videoId: string): Promise<BunnyVideo> {
		return this.request<BunnyVideo>(`/${encodeURIComponent(videoId)}`)
	}

	async listVideos(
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
	async updateVideo(videoId: string, input: BunnyUpdateVideoRequest): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}`, {
			json: input,
			method: 'POST',
		})
	}

	/** @description Deletes a video. Resolves when it is already gone. */
	async deleteVideo(videoId: string): Promise<void> {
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
	async uploadVideo(videoId: string, file: Blob | Uint8Array): Promise<BunnyStatusModel> {
		return this.request<BunnyStatusModel>(`/${encodeURIComponent(videoId)}`, {
			body: file as BodyInit,
			headers: { 'content-type': 'application/octet-stream' },
			method: 'PUT',
		})
	}

	/**
	 * @description Has Bunny fetch a video from a URL (`POST /videos/fetch`). The documented response is a status
	 * model; the new video's id is returned when Bunny includes it (`id`, `guid` or `videoId`).
	 */
	async fetchVideo(
		input: BunnyFetchVideoRequest,
		query: { collectionId?: string; thumbnailTime?: number } = {},
	): Promise<{ guid?: string } & BunnyStatusModel> {
		const result = await this.request<Record<string, unknown> & BunnyStatusModel>('/fetch', {
			json: input,
			method: 'POST',
			query,
		})
		const guid = [result?.guid, result?.id, result?.videoId].find(
			(v): v is string => typeof v === 'string' && v.length > 0,
		)
		return { ...result, ...(guid ? { guid } : {}) }
	}

	/**
	 * @description Sets the thumbnail from one of the generated ones (`thumbnail_1.jpg`…) or an image
	 * URL.
	 */
	async setThumbnail(videoId: string, thumbnailUrl: string): Promise<BunnyStatusModel> {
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
	async getStatistics(query: {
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
	async getHeatmap(videoId: string): Promise<BunnyHeatmap> {
		return this.request<BunnyHeatmap>(`/${encodeURIComponent(videoId)}/heatmap`)
	}

	// ---------------------------------------------------------------------------
	// Captions
	// ---------------------------------------------------------------------------

	/** @description Adds (or replaces) a caption track from a WebVTT/SRT file, sent base64-encoded. */
	async addCaption(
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

	async deleteCaption(videoId: string, srclang: string): Promise<void> {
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
	async transcribe(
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
