import { ProviderError } from '../../core/errors.js'

export class BunnyStreamError extends ProviderError {
	public constructor(message: string, status: number, details: unknown[] = []) {
		super(message, { details, provider: 'bunny', status })
		this.name = 'BunnyStreamError'
	}
}
