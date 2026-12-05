/**
 * @description Bunny Stream: the `bunnyStream()` provider for `videoPlugin`, plus
 * framework-agnostic helpers (REST client, embed and CDN token signing, webhook verification, URL
 * builders) with no Payload dependency.
 */
export { bunnyOptionsFromEnv } from '../providers/bunny/env.js'
export {
	BUNNY_API_STATUS_MAP,
	BUNNY_WEBHOOK_STATUS_MAP,
	bunnyApiStatus,
	bunnyError,
	bunnyWebhookStatus,
	captionToNeutral,
	isGeneratedCaption,
	MP4_FALLBACK_HEIGHTS,
	mp4FallbackFile,
	videoToAsset,
} from '../providers/bunny/mapping.js'
export type { BunnyStreamOptions } from '../providers/bunny/options.js'
export {
	BUNNY_CAPABILITIES,
	bunnyStream,
	BunnyStreamProvider,
} from '../providers/bunny/provider.js'
export {
	BUNNY_API_BASE_URL,
	BunnyStreamClient,
	BunnyStreamError,
} from '../providers/bunny/client.js'
export type { BunnyStreamClientOptions } from '../providers/bunny/client.js'
export {
	cdnToken,
	embedViewToken,
	parseDirectoryToken,
	signCdnUrl,
	tusUploadSignature,
	verifyCdnToken,
} from '../providers/bunny/signing.js'
export type { CdnTokenOptions } from '../providers/bunny/signing.js'
export * from '../providers/bunny/types.js'
export * from '../providers/bunny/urls.js'
export {
	BUNNY_SIGNATURE_ALGORITHM_HEADER,
	BUNNY_SIGNATURE_HEADER,
	BUNNY_SIGNATURE_VERSION_HEADER,
	bunnyWebhookHeaders,
	computeBunnyWebhookSignature,
	verifyBunnyWebhook,
} from '../providers/bunny/webhook.js'
export type { BunnyWebhookVerification } from '../providers/bunny/webhook.js'
