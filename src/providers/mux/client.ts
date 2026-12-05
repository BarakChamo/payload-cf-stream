import { ProviderError } from '../../core/errors.js'
import type {
	MuxAsset,
	MuxCreateAssetRequest,
	MuxCreateTrackRequest,
	MuxCreateUploadRequest,
	MuxEngagementHeatmap,
	MuxListAssetsQuery,
	MuxListAssetsResponse,
	MuxMetricBreakdown,
	MuxMetricOverall,
	MuxMetricTimeseries,
	MuxPlaybackId,
	MuxPlaybackPolicy,
	MuxSigningKey,
	MuxStaticRendition,
	MuxStaticRenditionResolution,
	MuxTrack,
	MuxUpdateAssetRequest,
	MuxUpdateTrackRequest,
	MuxUpload,
} from './types.js'

export const DEFAULT_MUX_API_BASE_URL = 'https://api.mux.com'

/** @description Mux's resumable uploads take chunks in multiples of 256 KiB (all but the last). */
export const MUX_CHUNK_MULTIPLE = 256 * 1024

export interface MuxClientOptions {
	/** @description Override the API base URL (tests, proxies). Default `https://api.mux.com`. */
	apiBaseUrl?: string
	/** @description Custom fetch implementation. Defaults to global fetch. */
	fetch?: typeof fetch
	/**
	 * @description How many times to retry 429 / 5xx responses (and network errors on idempotent
	 * requests). Default 3.
	 */
	maxRetries?: number
	/** @description Base delay for exponential backoff in ms. Default 500. */
	retryBaseDelayMs?: number
	/** @description Access token id (HTTP Basic user name). */
	tokenId: string
	/** @description Access token secret (HTTP Basic password). */
	tokenSecret: string
}

/** @description An error response from the Mux API. */
export class MuxError extends ProviderError {
	/** @description Mux's `error.messages`. */
	readonly messages: string[]
	/** @description Mux's `error.type`, e.g. `not_found` or `invalid_parameters`. */
	readonly type?: string

	constructor(message: string, status: number, error: { messages?: string[]; type?: string } = {}) {
		super(message, {
			details: error.type || error.messages?.length ? [error] : [],
			provider: 'mux',
			status,
		})
		this.name = 'MuxError'
		this.messages = error.messages ?? []
		this.type = error.type
	}

	override get isNotFound(): boolean {
		return this.status === 404 || this.type === 'not_found'
	}
}

interface RequestOptions {
	json?: unknown
	method?: string
	/** @description String, number and array fields; arrays repeat the parameter (`timeframe[]=…&timeframe[]=…`). */
	query?: object
}

/**
 * @description Query of a Mux Data request. `timeframe` is a pair of epoch seconds, both ends
 * inclusive.
 */
export interface MuxDataQuery {
	filters?: string[]
	group_by?: string
	limit?: number
	order_by?: string
	order_direction?: 'asc' | 'desc'
	timeframe: [number, number]
}

const sleep = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const enc = encodeURIComponent

/**
 * @description The useful part of a fetch network error (undici puts the code in `cause`, e.g.
 * ECONNRESET).
 */
const networkDetail = (err: unknown): string => {
	const cause = err as Error & { cause?: { code?: string; message?: string } }
	return cause?.cause?.code ?? cause?.cause?.message ?? cause?.message ?? String(err)
}

/**
 * @description Minimal, dependency-free client for the Mux Video REST API (HTTP Basic auth, `{ data
 * }` envelopes). Retries 429 and 5xx responses with exponential backoff, honouring `Retry-After`.
 *
 * @see https://www.mux.com/docs/api-reference
 */
export class MuxClient {
	readonly apiBaseUrl: string
	private readonly authorization: string
	private readonly fetchImpl: typeof fetch
	private readonly maxRetries: number
	private readonly retryBaseDelayMs: number

	constructor(options: MuxClientOptions) {
		if (!options.tokenId) {
			throw new Error('MuxClient: tokenId is required')
		}
		if (!options.tokenSecret) {
			throw new Error('MuxClient: tokenSecret is required')
		}
		this.authorization = `Basic ${Buffer.from(`${options.tokenId}:${options.tokenSecret}`).toString('base64')}`
		this.apiBaseUrl = (options.apiBaseUrl || DEFAULT_MUX_API_BASE_URL).replace(/\/+$/, '')
		this.fetchImpl = options.fetch ?? (async (...args) => globalThis.fetch(...args))
		this.maxRetries = options.maxRetries ?? 3
		this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
	}

	// ---------------------------------------------------------------------------
	// Low-level
	// ---------------------------------------------------------------------------

	/**
	 * @description Sends a request and unwraps Mux's `{ data }` envelope. Resolves `undefined` for
	 * empty bodies (204).
	 */
	async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
		return (await this.requestRaw<{ data: T }>(path, options))?.data
	}

	/**
	 * @description Like `request`, without unwrapping (for responses with fields next to `data`, e.g.
	 * `next_cursor`).
	 */
	async requestRaw<T>(path: string, options: RequestOptions = {}): Promise<T> {
		const url = new URL(`${this.apiBaseUrl}${path}`)
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (Array.isArray(value)) {
				for (const item of value as unknown[]) {
					url.searchParams.append(key, String(item))
				}
			} else if (typeof value === 'string' || typeof value === 'number') {
				url.searchParams.set(key, String(value))
			}
		}
		const headers: Record<string, string> = {
			Accept: 'application/json',
			Authorization: this.authorization,
		}
		let body: string | undefined
		if (options.json !== undefined) {
			headers['Content-Type'] = 'application/json'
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
					await sleep(this.backoff(attempt))
					continue
				}
				throw new MuxError(
					`Could not reach the Mux API (${method} ${url.pathname}): ${networkDetail(error)}`,
					0,
				)
			}
			// 429: Mux rate limits (POST ~1/s, others ~5/s). Safe to retry any method: the request was refused.
			const retryable =
				response.status === 429 ||
				(response.status >= 500 && (idempotent || response.status === 503))
			if (retryable && attempt < this.maxRetries) {
				attempt++
				await response.body?.cancel().catch(() => {})
				await sleep(this.backoff(attempt, response))
				continue
			}
			const text = await response.text()
			if (!response.ok) {
				let error: { messages?: string[]; type?: string } = {}
				try {
					error = (JSON.parse(text) as { error?: typeof error }).error ?? {}
				} catch {
					// Non-JSON error body
				}
				const detail = error.messages?.length ? error.messages.join('; ') : text.slice(0, 200)
				throw new MuxError(
					`Mux API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
					response.status,
					error,
				)
			}
			if (!text) {
				return undefined as T
			}
			return JSON.parse(text) as T
		}
	}

	// ---------------------------------------------------------------------------
	// Direct uploads
	// ---------------------------------------------------------------------------

	async createUpload(body: MuxCreateUploadRequest): Promise<MuxUpload> {
		return this.request<MuxUpload>('/video/v1/uploads', { json: body, method: 'POST' })
	}

	async getUpload(uploadId: string): Promise<MuxUpload> {
		return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}`)
	}

	async cancelUpload(uploadId: string): Promise<MuxUpload> {
		return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}/cancel`, { method: 'PUT' })
	}

	/**
	 * @description Sends a file to a direct-upload URL: one `PUT` when it fits in `chunkSize`,
	 * otherwise resumable `PUT`s with `Content-Range` headers (308 = continue). No Mux credentials
	 * are sent: the URL is signed. Each request is retried on network errors, 429 and 5xx
	 * (`maxRetries`, backoff from `retryBaseDelayMs`); a final failure is a `MuxError` naming the
	 * bytes that could not be sent.
	 */
	async putFile(url: string, file: Blob, chunkSize = 0): Promise<void> {
		const total = file.size
		if (!chunkSize || total <= chunkSize) {
			await this.putChunk(url, file, undefined, `the file (${total} bytes)`)
			return
		}
		let offset = 0
		while (offset < total) {
			const end = Math.min(offset + chunkSize, total)
			const res = await this.putChunk(
				url,
				file.slice(offset, end),
				`bytes ${offset}-${end - 1}/${total}`,
				`bytes ${offset}-${end - 1} of ${total}`,
			)
			const range = /bytes=\d+-(\d+)/.exec(res.headers.get('range') ?? '')
			offset = range ? Number(range[1]) + 1 : end
		}
	}

	/**
	 * @description One `PUT` to a direct-upload URL. Network errors, 429 and 5xx are retried with exponential
	 * backoff: the URL is resumable, so sending the same byte range again is safe (bytes the server
	 * already has are ignored). Resolves on 2xx and 308 (resume incomplete).
	 */
	private async putChunk(
		url: string,
		body: Blob,
		contentRange: string | undefined,
		what: string,
	): Promise<Response> {
		let attempt = 0
		while (true) {
			let res: Response
			try {
				res = await this.fetchImpl(url, {
					body,
					headers: contentRange ? { 'Content-Range': contentRange } : {},
					method: 'PUT',
				})
			} catch (error) {
				if (attempt < this.maxRetries) {
					attempt++
					await sleep(this.backoff(attempt))
					continue
				}
				throw new MuxError(
					`Mux upload failed: could not send ${what} after ${attempt + 1} attempts (${networkDetail(error)})`,
					0,
				)
			}
			await res.body?.cancel().catch(() => {})
			if (res.ok || res.status === 308) {
				return res
			}
			const retryable = res.status === 429 || res.status >= 500
			if (retryable && attempt < this.maxRetries) {
				attempt++
				await sleep(this.backoff(attempt, res))
				continue
			}
			const tries = attempt ? ` after ${attempt + 1} attempts` : ''
			throw new MuxError(
				`Mux upload failed (HTTP ${res.status}) sending ${what}${tries}`,
				res.status,
			)
		}
	}

	/**
	 * @description The delay before retry number `attempt` (1-based): `Retry-After` when the response
	 * has one, else exponential.
	 */
	private backoff(attempt: number, response?: Response): number {
		const retryAfter = Number(response?.headers.get('retry-after'))
		return Number.isFinite(retryAfter) && retryAfter > 0
			? Math.min(retryAfter * 1000, 30_000)
			: this.retryBaseDelayMs * 2 ** (attempt - 1)
	}

	// ---------------------------------------------------------------------------
	// Assets
	// ---------------------------------------------------------------------------

	async createAsset(body: MuxCreateAssetRequest): Promise<MuxAsset> {
		return this.request<MuxAsset>('/video/v1/assets', { json: body, method: 'POST' })
	}

	async getAsset(assetId: string): Promise<MuxAsset> {
		return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`)
	}

	async listAssets(query: MuxListAssetsQuery = {}): Promise<MuxListAssetsResponse> {
		return this.requestRaw<MuxListAssetsResponse>('/video/v1/assets', { query })
	}

	async updateAsset(assetId: string, body: MuxUpdateAssetRequest): Promise<MuxAsset> {
		return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`, {
			json: body,
			method: 'PATCH',
		})
	}

	/**
	 * @description Clears the asset's `thumbnail_time`, returning it to Mux's default frame (the
	 * middle of the video).
	 */
	async deleteThumbnailTime(assetId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/thumbnail-time`, { method: 'DELETE' })
	}

	/** @description Deletes an asset. Resolves `false` if it did not exist. */
	async deleteAsset(assetId: string): Promise<boolean> {
		try {
			await this.request(`/video/v1/assets/${enc(assetId)}`, { method: 'DELETE' })
			return true
		} catch (error) {
			if (error instanceof MuxError && error.isNotFound) {
				return false
			}
			throw error
		}
	}

	// ---------------------------------------------------------------------------
	// Playback ids
	// ---------------------------------------------------------------------------

	async createPlaybackId(assetId: string, policy: MuxPlaybackPolicy): Promise<MuxPlaybackId> {
		return this.request<MuxPlaybackId>(`/video/v1/assets/${enc(assetId)}/playback-ids`, {
			json: { policy },
			method: 'POST',
		})
	}

	async deletePlaybackId(assetId: string, playbackId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/playback-ids/${enc(playbackId)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Tracks (captions and alternate audio)
	// ---------------------------------------------------------------------------

	async createTrack(assetId: string, body: MuxCreateTrackRequest): Promise<MuxTrack> {
		return this.request<MuxTrack>(`/video/v1/assets/${enc(assetId)}/tracks`, {
			json: body,
			method: 'POST',
		})
	}

	/** @description Renames a track (`name` must stay unique among the asset's tracks of its type). */
	async updateTrack(
		assetId: string,
		trackId: string,
		body: MuxUpdateTrackRequest,
	): Promise<MuxTrack> {
		return this.request<MuxTrack>(`/video/v1/assets/${enc(assetId)}/tracks/${enc(trackId)}`, {
			json: body,
			method: 'PATCH',
		})
	}

	async deleteTrack(assetId: string, trackId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/tracks/${enc(trackId)}`, {
			method: 'DELETE',
		})
	}

	/** @description Starts automatic captions from an audio track. Resolves the new text tracks. */
	async generateSubtitles(
		assetId: string,
		audioTrackId: string,
		subtitles: { language_code: string; name?: string }[],
	): Promise<MuxTrack[]> {
		return this.request<MuxTrack[]>(
			`/video/v1/assets/${enc(assetId)}/tracks/${enc(audioTrackId)}/generate-subtitles`,
			{
				json: { generated_subtitles: subtitles },
				method: 'POST',
			},
		)
	}

	// ---------------------------------------------------------------------------
	// Static renditions (downloads)
	// ---------------------------------------------------------------------------

	async createStaticRendition(
		assetId: string,
		resolution: MuxStaticRenditionResolution,
	): Promise<MuxStaticRendition> {
		return this.request<MuxStaticRendition>(`/video/v1/assets/${enc(assetId)}/static-renditions`, {
			json: { resolution },
			method: 'POST',
		})
	}

	async deleteStaticRendition(assetId: string, renditionId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/static-renditions/${enc(renditionId)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Signing keys (need an access token with System write permission)
	// ---------------------------------------------------------------------------

	async createSigningKey(): Promise<MuxSigningKey> {
		return this.request<MuxSigningKey>('/system/v1/signing-keys', { method: 'POST' })
	}

	async listSigningKeys(): Promise<MuxSigningKey[]> {
		return this.request<MuxSigningKey[]>('/system/v1/signing-keys')
	}

	async deleteSigningKey(id: string): Promise<void> {
		await this.request(`/system/v1/signing-keys/${enc(id)}`, { method: 'DELETE' })
	}

	// ---------------------------------------------------------------------------
	// Mux Data (needs an access token with Mux Data read permission)
	// ---------------------------------------------------------------------------

	/**
	 * @description A Data metric (`views`, `playing_time`, `unique_viewers`, …) over a timeframe:
	 * overall, as a timeseries, or broken down.
	 */
	dataMetric(metric: string, view: 'overall', query: MuxDataQuery): Promise<MuxMetricOverall>
	dataMetric(metric: string, view: 'timeseries', query: MuxDataQuery): Promise<MuxMetricTimeseries>
	dataMetric(metric: string, view: 'breakdown', query: MuxDataQuery): Promise<MuxMetricBreakdown>
	async dataMetric(
		metric: string,
		view: 'breakdown' | 'overall' | 'timeseries',
		{ filters, timeframe, ...query }: MuxDataQuery,
	): Promise<unknown> {
		return this.requestRaw(`/data/v1/metrics/${enc(metric)}/${view}`, {
			query: { ...query, 'filters[]': filters, 'timeframe[]': timeframe },
		})
	}

	/** @description An asset's engagement heatmap (beta). */
	async engagementHeatmap(
		assetId: string,
		timeframe: [number, number],
	): Promise<MuxEngagementHeatmap> {
		return this.requestRaw(`/data/v1/engagement/assets/${enc(assetId)}/heatmap`, {
			query: { 'timeframe[]': timeframe },
		})
	}
}
