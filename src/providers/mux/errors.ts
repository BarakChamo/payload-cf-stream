import { ProviderError } from '../../core/errors.js'
import { nonEmpty } from '../guards.js'

/** @description Mux's `error` object of a failed request. */
export interface MuxErrorBody {
	messages?: string[]
	type?: string
}

/** @description An error response from the Mux API. */
export class MuxError extends ProviderError {
	/** @description Mux's `error.messages`. */
	public readonly messages: string[]
	/** @description Mux's `error.type`, e.g. `not_found` or `invalid_parameters`. */
	public readonly type?: string

	public constructor(message: string, status: number, error: MuxErrorBody = {}) {
		const hasDetails =
			nonEmpty(error.type) !== undefined ||
			(error.messages !== undefined && error.messages.length > 0)
		super(message, {
			details: hasDetails ? [error] : [],
			provider: 'mux',
			status,
		})
		this.name = 'MuxError'
		this.messages = error.messages ?? []
		this.type = error.type
	}

	public override get isNotFound(): boolean {
		return this.status === 404 || this.type === 'not_found'
	}
}
