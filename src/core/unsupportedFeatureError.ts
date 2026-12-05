/** @description Thrown by the core when a provider lacks a capability an operation needs (HTTP 501). */
export class UnsupportedFeatureError extends Error {
	public readonly status = 501

	public constructor(provider: string, feature: string) {
		super(`The "${provider}" provider does not support ${feature}.`)
		this.name = 'UnsupportedFeatureError'
	}
}
