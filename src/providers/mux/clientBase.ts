import { isRecord, nonEmpty } from '../guards.js'
import type { FetchInit } from '../http.js'
import { fetchWithRetries, isRetryableStatus, retryDelayMs } from '../http.js'
import type { MuxErrorBody } from './errors.js'
import { MuxError } from './errors.js'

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

export interface RequestOptions {
	json?: unknown
	method?: string
	/**
	 * @description String, number and array fields; arrays repeat the parameter
	 * (`timeframe[]=…&timeframe[]=…`).
	 */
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

/** @description Mux's `error` object of a failed response body (provider JSON). */
const parseErrorBody = (text: string): MuxErrorBody => {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		// Non-JSON error body
		return {}
	}
	const error = isRecord(parsed) ? parsed.error : undefined
	if (!isRecord(error)) {
		return {}
	}
	const { messages, type } = error
	return {
		...(Array.isArray(messages)
			? { messages: messages.filter((m): m is string => typeof m === 'string') }
			: {}),
		...(typeof type === 'string' ? { type } : {}),
	}
}

/** @description The JSON body of a response (`undefined` when empty), or a {@link MuxError}. */
const readBody = async (response: Response): Promise<unknown> => {
	const text = await response.text()
	if (!response.ok) {
		const error = parseErrorBody(text)
		const detail =
			error.messages !== undefined && error.messages.length > 0
				? error.messages.join('; ')
				: text.slice(0, 200)
		throw new MuxError(
			`Mux API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
			response.status,
			error,
		)
	}
	if (!text) {
		return undefined
	}
	return JSON.parse(text)
}

/** @description Transport of the Mux REST client: auth, retries and `{ data }` envelopes. */
export class MuxClientBase {
	public readonly apiBaseUrl: string
	protected readonly fetchImpl: typeof fetch
	protected readonly maxRetries: number
	private readonly authorization: string
	private readonly retryBaseDelayMs: number

	public constructor(options: MuxClientOptions) {
		if (!options.tokenId) {
			throw new Error('MuxClient: tokenId is required')
		}
		if (!options.tokenSecret) {
			throw new Error('MuxClient: tokenSecret is required')
		}
		this.authorization = `Basic ${Buffer.from(`${options.tokenId}:${options.tokenSecret}`).toString('base64')}`
		this.apiBaseUrl = (nonEmpty(options.apiBaseUrl) ?? DEFAULT_MUX_API_BASE_URL).replace(
			/\/+$/u,
			'',
		)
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
	public async request<T>(path: string, options?: RequestOptions): Promise<T>
	public async request(path: string, options: RequestOptions = {}): Promise<unknown> {
		const body: unknown = await this.requestRaw(path, options)
		return isRecord(body) ? body.data : undefined
	}

	/**
	 * @description Like `request`, without unwrapping (for responses with fields next to `data`, e.g.
	 * `next_cursor`).
	 */
	public async requestRaw<T>(path: string, options?: RequestOptions): Promise<T>
	public async requestRaw(path: string, options: RequestOptions = {}): Promise<unknown> {
		const url = new URL(`${this.apiBaseUrl}${path}`)
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (Array.isArray(value)) {
				const items: unknown[] = value
				for (const item of items) {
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
		return readBody(await this.fetchWithRetries(url, { body, headers, method }))
	}

	/**
	 * @description The delay before retry number `attempt` (1-based): `Retry-After` when the response
	 * has one, else exponential.
	 */
	protected backoff(attempt: number, response?: Response): number {
		return retryDelayMs(this.retryBaseDelayMs, attempt - 1, response)
	}

	/**
	 * @description Fetches with retries. Network failures are retried only for idempotent requests (a
	 * retried POST could create duplicates). 429: Mux rate limits (POST ~1/s, others ~5/s); safe to
	 * retry any method, the request was refused.
	 */
	private async fetchWithRetries(url: URL, init: FetchInit): Promise<Response> {
		return fetchWithRetries(
			{
				baseDelayMs: this.retryBaseDelayMs,
				fetch: this.fetchImpl,
				isRetryable: isRetryableStatus,
				maxRetries: this.maxRetries,
				provider: 'Mux',
				unreachable: (message) => new MuxError(message, 0),
			},
			url,
			init,
		)
	}
}
