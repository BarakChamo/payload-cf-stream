/** @description HTTP helpers shared by the provider REST clients. */

export const sleep = async (ms: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})

/**
 * @description Swallows a rejection: for best-effort cleanup (deleting a half-created video,
 * draining a response body) whose failure must not mask the original outcome.
 */
export const ignoreError = (): void => {
	// Intentionally empty: the failure is irrelevant to the caller.
}

const stringField = (value: unknown, key: string): string | undefined => {
	if (typeof value !== 'object' || value === null) {
		return undefined
	}
	const field: unknown = Reflect.get(value, key)
	return typeof field === 'string' ? field : undefined
}

/**
 * @description The most useful detail of a failed `fetch`: undici puts the system error (e.g.
 * `ECONNREFUSED`) in `cause`.
 */
export const networkErrorDetail = (error: unknown): string => {
	const cause: unknown =
		typeof error === 'object' && error !== null ? Reflect.get(error, 'cause') : undefined
	return (
		stringField(cause, 'code') ??
		stringField(cause, 'message') ??
		stringField(error, 'message') ??
		(typeof error === 'string' ? error : 'unknown error')
	)
}

/**
 * @description Bytes as a fetch body: the same view when they sit in an `ArrayBuffer`, a copy when
 * they sit in a `SharedArrayBuffer` (which `BodyInit` doesn't take).
 */
export const toBodyBytes = (file: Uint8Array): Uint8Array<ArrayBuffer> => {
	const { buffer } = file
	return buffer instanceof ArrayBuffer
		? new Uint8Array(buffer, file.byteOffset, file.byteLength)
		: Uint8Array.from(file)
}

/** @description A file as a Blob, without copying bytes that already sit in an `ArrayBuffer`. */
export const toBlob = (file: Blob | Uint8Array): Blob =>
	file instanceof Blob ? file : new Blob([toBodyBytes(file)])

/** @description What the REST clients hand to `fetch`. */
export interface FetchInit {
	body: BodyInit | null | undefined
	headers: Record<string, string>
	method: string
}

/** @description How a provider client retries: the transport, the budget and its two policies. */
export interface RetryConfig {
	/** @description Base delay for exponential backoff in ms. */
	baseDelayMs: number
	fetch: typeof fetch
	/** @description Whether a response with this status is worth repeating. */
	isRetryable: (status: number, idempotent: boolean) => boolean
	maxRetries: number
	/** @description The provider's name, for the error of a network failure that won't be retried. */
	provider: string
	/** @description Builds the provider's error for a network failure (status 0). */
	unreachable: (message: string) => Error
}

/**
 * @description Retry policy of Cloudflare and Mux: 429, and 5xx when repeating is safe (idempotent
 * requests, or 503, which means the request wasn't processed).
 */
export const isRetryableStatus = (status: number, idempotent: boolean): boolean =>
	status === 429 || (status >= 500 && (idempotent || status === 503))

/**
 * @description The delay before retry number `retry` (0-based): `Retry-After` when the response has
 * one (capped at 30s), else exponential.
 */
export const retryDelayMs = (baseDelayMs: number, retry: number, response?: Response): number => {
	const retryAfter = Number(response?.headers.get('retry-after'))
	return Number.isFinite(retryAfter) && retryAfter > 0
		? Math.min(retryAfter * 1000, 30_000)
		: baseDelayMs * 2 ** retry
}

/** @description One fetch; `null` when it failed on the network and may be retried. */
const tryFetch = async (
	config: RetryConfig,
	url: URL,
	init: FetchInit,
	retry: boolean,
): Promise<null | Response> => {
	try {
		return await config.fetch(url, init)
	} catch (error) {
		if (retry) {
			return null
		}
		throw config.unreachable(
			`Could not reach the ${config.provider} API (${init.method} ${url.pathname}): ${networkErrorDetail(error)}`,
		)
	}
}

/**
 * @description Fetches with retries. Network failures are retried only for idempotent requests (a
 * retried POST could create duplicates); responses per `config.isRetryable`.
 */
export const fetchWithRetries = async (
	config: RetryConfig,
	url: URL,
	init: FetchInit,
): Promise<Response> => {
	const idempotent = ['DELETE', 'GET', 'HEAD', 'PUT'].includes(init.method)
	let attempt = 0
	for (;;) {
		const canRetry = attempt < config.maxRetries
		const response = await tryFetch(config, url, init, idempotent && canRetry)
		if (response === null) {
			await sleep(retryDelayMs(config.baseDelayMs, attempt))
		} else {
			if (!config.isRetryable(response.status, idempotent) || !canRetry) {
				return response
			}
			const delay = retryDelayMs(config.baseDelayMs, attempt, response)
			await response.body?.cancel().catch(ignoreError)
			await sleep(delay)
		}
		attempt += 1
	}
}
