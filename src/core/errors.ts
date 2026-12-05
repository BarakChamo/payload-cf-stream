/**
 * @description Base class for errors returned by a video provider's API. Endpoints map these to HTTP responses
 * (404 → 404, 429 → 429, anything else → 502) and include `details` as `providerErrors`.
 */
export class ProviderError extends Error {
	/** @description Provider-specific error details (e.g. Cloudflare's `errors` array). */
	public readonly details: unknown[]
	/**
	 * @description Brand checked by `isProviderError` (instanceof breaks when a bundler duplicates
	 * this module).
	 */
	public readonly isProviderError = true
	/** @description Id of the provider that failed, e.g. `cloudflare`. */
	public readonly provider: string
	/** @description HTTP status from the provider, or 0 when it couldn't be reached. */
	public readonly status: number

	public constructor(
		message: string,
		options: { details?: unknown[]; provider: string; status: number },
	) {
		super(message)
		this.name = 'ProviderError'
		this.provider = options.provider
		this.status = options.status
		this.details = options.details ?? []
	}

	/** @description True when the provider reports that the resource doesn't exist. */
	public get isNotFound(): boolean {
		return this.status === 404
	}
}

export const isProviderError = (err: unknown): err is ProviderError =>
	err instanceof ProviderError ||
	(typeof err === 'object' &&
		err !== null &&
		(err as { isProviderError?: unknown }).isProviderError === true)

export { UnsupportedFeatureError } from './unsupportedFeatureError.js'
