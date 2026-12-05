import { isRecord, nonEmpty } from '../guards.js'
import type { FetchInit } from '../http.js'
import { fetchWithRetries, isRetryableStatus } from '../http.js'
import { CloudflareStreamError } from './errors.js'
import type { StreamApiMessage } from './types.js'

export const DEFAULT_API_BASE_URL = 'https://api.cloudflare.com/client/v4'
/** @description Cloudflare's limit for basic (single POST) uploads. */
export const BASIC_UPLOAD_MAX_BYTES = 200 * 1024 * 1024
/**
 * @description The longest `maxDurationSeconds` Cloudflare accepts; reserved by server uploads that
 * don't set one.
 */
export const UPLOAD_MAX_DURATION_SECONDS = 36_000

export interface StreamClientOptions {
	accountId: string
	/** @description Override the API base URL (used by tests / proxies). */
	apiBaseUrl?: string
	apiToken: string
	/** @description Custom fetch implementation. Defaults to global fetch. */
	fetch?: typeof fetch
	/** @description How many times to retry 429 / 5xx responses. Default 3. */
	maxRetries?: number
	/** @description Base delay for exponential backoff in ms. Default 500. */
	retryBaseDelayMs?: number
}

export interface RequestOptions {
	body?: BodyInit | null
	headers?: Record<string, string>
	json?: unknown
	method?: string
	query?: Record<string, boolean | number | string | undefined>
	/** @description Return the raw Response instead of unwrapping the JSON envelope. */
	raw?: boolean
}

/** @description Formats Cloudflare errors, appending the (often more useful) `messages` details. */
const describeMessages = (errors: StreamApiMessage[], messages: StreamApiMessage[]): string => {
	const parts = errors.map((e) => `${e.code}: ${e.message}`)
	for (const m of messages) {
		if (!errors.some((e) => e.message === m.message)) {
			parts.push(m.message)
		}
	}
	return parts.join('; ')
}

const isApiMessage = (value: unknown): value is StreamApiMessage =>
	isRecord(value) && typeof value.message === 'string'

/** @description The `errors` / `messages` list of a Cloudflare envelope (provider JSON). */
const apiMessages = (value: unknown): StreamApiMessage[] =>
	Array.isArray(value) ? value.filter((m) => isApiMessage(m)) : []

/** @description Turns a failed response into a {@link CloudflareStreamError}. */
export const toStreamError = async (response: Response): Promise<CloudflareStreamError> => {
	let errors: StreamApiMessage[] = []
	let messages: StreamApiMessage[] = []
	let text = ''
	try {
		text = await response.text()
		const parsed: unknown = JSON.parse(text)
		if (isRecord(parsed)) {
			errors = apiMessages(parsed.errors)
			messages = apiMessages(parsed.messages)
		}
	} catch {
		// Non-JSON error body
	}
	const detail = errors.length > 0 ? describeMessages(errors, messages) : text.slice(0, 200)
	return new CloudflareStreamError(
		`Cloudflare Stream API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
		response.status,
		errors,
	)
}

/** @description The `result` of a Cloudflare envelope, or the body itself when it isn't one. */
const unwrap = async (response: Response): Promise<unknown> => {
	if (!response.ok) {
		throw await toStreamError(response)
	}
	const text = await response.text()
	if (!text) {
		return undefined
	}
	let envelope: unknown
	try {
		envelope = JSON.parse(text)
	} catch {
		// Some endpoints (e.g. caption VTT) return plain text
		return text
	}
	if (isRecord(envelope) && 'success' in envelope) {
		if (envelope.success !== true) {
			const errors = apiMessages(envelope.errors)
			const detail = describeMessages(errors, apiMessages(envelope.messages))
			throw new CloudflareStreamError(
				`Cloudflare Stream API error${detail ? `: ${detail}` : ''}`,
				response.status,
				errors,
			)
		}
		return envelope.result
	}
	return envelope
}

/** @description Transport of the Cloudflare Stream REST client: auth, retries and envelopes. */
export class StreamClientBase {
	public readonly accountId: string
	public readonly apiBaseUrl: string
	protected readonly fetchImpl: typeof fetch
	private readonly apiToken: string
	private readonly maxRetries: number
	private readonly retryBaseDelayMs: number

	public constructor(options: StreamClientOptions) {
		if (!options.accountId) {
			throw new Error('StreamClient: accountId is required')
		}
		if (!options.apiToken) {
			throw new Error('StreamClient: apiToken is required')
		}
		this.accountId = options.accountId
		this.apiToken = options.apiToken
		this.apiBaseUrl = (nonEmpty(options.apiBaseUrl) ?? DEFAULT_API_BASE_URL).replace(/\/+$/u, '')
		this.fetchImpl = options.fetch ?? (async (...args) => globalThis.fetch(...args))
		this.maxRetries = options.maxRetries ?? 3
		this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
	}

	/** @description Base URL for this account's Stream endpoints. */
	public get streamUrl(): string {
		return `${this.apiBaseUrl}/accounts/${encodeURIComponent(this.accountId)}/stream`
	}

	// ---------------------------------------------------------------------------
	// Low-level request helpers
	// ---------------------------------------------------------------------------

	public async request(path: string, options: RequestOptions & { raw: true }): Promise<Response>
	public async request<T>(path: string, options?: RequestOptions): Promise<T>
	public async request(path: string, options: RequestOptions = {}): Promise<unknown> {
		const url = new URL(`${this.streamUrl}${path}`)
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (value !== undefined) {
				url.searchParams.set(key, String(value))
			}
		}
		const headers: Record<string, string> = {
			Authorization: `Bearer ${this.apiToken}`,
			...options.headers,
		}
		let body = options.body
		if (options.json !== undefined) {
			headers['Content-Type'] = 'application/json'
			body = JSON.stringify(options.json)
		}
		const method = (options.method ?? 'GET').toUpperCase()
		const response = await this.fetchWithRetries(url, { body, headers, method })
		if (options.raw === true) {
			if (!response.ok) {
				throw await toStreamError(response)
			}
			return response
		}
		return unwrap(response)
	}

	/**
	 * @description Fetches, retrying network failures, 429 and 5xx when repeating is safe. Network
	 * failures are retried only for idempotent requests (a retried POST could create duplicates);
	 * 5xx likewise, except 503.
	 */
	private async fetchWithRetries(url: URL, init: FetchInit): Promise<Response> {
		return fetchWithRetries(
			{
				baseDelayMs: this.retryBaseDelayMs,
				fetch: this.fetchImpl,
				isRetryable: isRetryableStatus,
				maxRetries: this.maxRetries,
				provider: 'Cloudflare Stream',
				unreachable: (message) => new CloudflareStreamError(message, 0),
			},
			url,
			init,
		)
	}
}
