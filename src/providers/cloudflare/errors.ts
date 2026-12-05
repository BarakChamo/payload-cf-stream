import { ProviderError } from '../../core/errors.js'
import type { StreamApiMessage } from './types.js'

export class CloudflareStreamError extends ProviderError {
	public readonly errors: StreamApiMessage[]

	public constructor(message: string, status: number, errors: StreamApiMessage[] = []) {
		super(message, { details: errors, provider: 'cloudflare', status })
		this.name = 'CloudflareStreamError'
		this.errors = errors
	}

	/** @description True when Cloudflare reports the resource doesn't exist. */
	public override get isNotFound(): boolean {
		return (
			this.status === 404 ||
			this.errors.some((e) => e.code === 10_003 || /not found/iu.test(e.message))
		)
	}
}
