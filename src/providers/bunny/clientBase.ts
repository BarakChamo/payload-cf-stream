import { isRecord, nonEmpty } from '../guards.js'
import { ignoreError, networkErrorDetail, sleep } from '../http.js'
import { BunnyStreamError } from './errors.js'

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

export interface RequestOptions {
	body?: BodyInit | null
	headers?: Record<string, string>
	json?: unknown
	/** @description The path is relative to the library (`/library/{id}`), not to its videos. */
	library?: boolean
	method?: string
	query?: Record<string, boolean | number | string | undefined>
}

interface FetchInit {
	body: BodyInit | null | undefined
	headers: Record<string, string>
	method: string
}

const parseJson = (text: string): unknown => {
	try {
		return text ? JSON.parse(text) : undefined
	} catch {
		return undefined
	}
}

const stringOrUndefined = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The parsed body of a response, or a {@link BunnyStreamError}. */
const readBody = async (response: Response): Promise<unknown> => {
	const text = await response.text()
	const parsed = parseJson(text)
	// Bunny's status model (provider JSON): `success`, `message`, `statusCode`.
	const status = isRecord(parsed) ? parsed : undefined
	if (!response.ok) {
		const detail = stringOrUndefined(status?.message) ?? text.slice(0, 200)
		throw new BunnyStreamError(
			`Bunny Stream API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
			response.status,
			parsed === undefined ? [] : [parsed],
		)
	}
	if (status?.success === false) {
		const statusCode = status.statusCode
		throw new BunnyStreamError(
			`Bunny Stream API error: ${stringOrUndefined(status.message) ?? 'request failed'}`,
			typeof statusCode === 'number' ? statusCode : 400,
			[status],
		)
	}
	return parsed
}

/** @description Transport of the Bunny Stream client: auth, retries and error bodies. */
export class BunnyStreamClientBase {
	public readonly apiBaseUrl: string
	public readonly libraryId: string
	private readonly apiKey: string
	private readonly fetchImpl: typeof fetch
	private readonly maxRetries: number
	private readonly retryBaseDelayMs: number

	public constructor(options: BunnyStreamClientOptions) {
		// JavaScript callers may pass anything.
		const libraryId: unknown = options.libraryId
		if (libraryId === undefined || libraryId === null || libraryId === '') {
			throw new Error('BunnyStreamClient: libraryId is required')
		}
		if (!options.apiKey) {
			throw new Error('BunnyStreamClient: apiKey is required')
		}
		this.libraryId = String(options.libraryId)
		this.apiKey = options.apiKey
		this.apiBaseUrl = (nonEmpty(options.apiBaseUrl) ?? BUNNY_API_BASE_URL).replace(/\/+$/u, '')
		this.fetchImpl = options.fetch ?? (async (...args) => globalThis.fetch(...args))
		this.maxRetries = options.maxRetries ?? 3
		this.retryBaseDelayMs = options.retryBaseDelayMs ?? 500
	}

	/** @description Base URL of this library's endpoints. */
	public get libraryUrl(): string {
		return `${this.apiBaseUrl}/library/${encodeURIComponent(this.libraryId)}`
	}

	/** @description Base URL of this library's video endpoints. */
	public get videosUrl(): string {
		return `${this.libraryUrl}/videos`
	}

	// ---------------------------------------------------------------------------
	// Low-level request helper
	// ---------------------------------------------------------------------------

	public async request<T>(path: string, options?: RequestOptions): Promise<T>
	public async request(path: string, options: RequestOptions = {}): Promise<unknown> {
		const url = new URL(`${options.library === true ? this.libraryUrl : this.videosUrl}${path}`)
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
		return readBody(await this.fetchWithRetries(url, { body, headers, method }))
	}

	private backoff(attempt: number): number {
		return this.retryBaseDelayMs * 2 ** attempt
	}

	/**
	 * @description Fetches with retries. Network failures are retried only for idempotent requests
	 * (a retried POST could create duplicates). Bunny publishes no rate limits; back off on 429 and
	 * 5xx anyway.
	 */
	private async fetchWithRetries(url: URL, init: FetchInit): Promise<Response> {
		const idempotent = ['DELETE', 'GET', 'HEAD', 'PUT'].includes(init.method)
		let attempt = 0
		for (;;) {
			const canRetry = attempt < this.maxRetries
			const response = await this.tryFetch(url, init, idempotent && canRetry)
			if (response === null) {
				await sleep(this.backoff(attempt))
			} else {
				if (!(response.status === 429 || response.status >= 500) || !canRetry) {
					return response
				}
				const retryAfter = Number(response.headers.get('retry-after'))
				const delay =
					Number.isFinite(retryAfter) && retryAfter > 0
						? Math.min(retryAfter * 1000, 30_000)
						: this.backoff(attempt)
				await response.body?.cancel().catch(ignoreError)
				await sleep(delay)
			}
			attempt += 1
		}
	}

	/** @description One fetch; `null` when it failed on the network and may be retried. */
	private async tryFetch(url: URL, init: FetchInit, retry: boolean): Promise<null | Response> {
		try {
			return await this.fetchImpl(url, init)
		} catch (error) {
			if (retry) {
				return null
			}
			throw new BunnyStreamError(
				`Could not reach the Bunny Stream API (${init.method} ${url.pathname}): ${networkErrorDetail(error)}`,
				0,
			)
		}
	}
}
