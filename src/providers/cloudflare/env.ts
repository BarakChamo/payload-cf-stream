import { envFlag } from '../../utils/envFlag.js'
import type { Env } from '../envHelpers.js'
import { envNumber, envString, stripUndefined } from '../envHelpers.js'
import type { CloudflareStreamOptions } from './options.js'

export { envNumber } from '../envHelpers.js'

const signingKeyFromEnv = (env: Env): CloudflareStreamOptions['signingKey'] => {
	const keyId = envString(env.CLOUDFLARE_STREAM_SIGNING_KEY_ID)
	const pem = envString(env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM)
	const jwk = envString(env.CLOUDFLARE_STREAM_SIGNING_KEY_JWK)
	return keyId !== undefined && (pem !== undefined || jwk !== undefined)
		? stripUndefined({ jwk, keyId, pem })
		: undefined
}

/**
 * @description Cloudflare Stream options from environment variables, or `null` when
 * `CLOUDFLARE_ACCOUNT_ID` isn't set.
 *
 * | Variable                                                  | Option                        |
 * | --------------------------------------------------------- | ----------------------------- |
 * | `CLOUDFLARE_ACCOUNT_ID`                                   | `accountId`                   |
 * | `CLOUDFLARE_STREAM_API_TOKEN` (or `CLOUDFLARE_API_TOKEN`) | `apiToken`                    |
 * | `CLOUDFLARE_STREAM_ANALYTICS_TOKEN`                       | `analyticsToken`              |
 * | `CLOUDFLARE_STREAM_API_BASE_URL`                          | `apiBaseUrl`                  |
 * | `CLOUDFLARE_STREAM_CUSTOMER_CODE`                         | `customerCode`                |
 * | `CLOUDFLARE_STREAM_DELIVERY_BASE_URL`                     | `deliveryBaseUrl`             |
 * | `CLOUDFLARE_STREAM_WEBHOOK_SECRET`                        | `webhook.secret`              |
 * | `CLOUDFLARE_STREAM_SIGNED_PLAYBACK`                       | `signedPlayback`              |
 * | `CLOUDFLARE_STREAM_SIGNING_KEY_ID` + `_PEM` or `_JWK`     | `signingKey`                  |
 * | `CLOUDFLARE_STREAM_MAX_DURATION_SECONDS`                  | `upload.maxDurationSeconds`   |
 * | `CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES`               | `upload.directUploadMaxBytes` |
 * | `CLOUDFLARE_STREAM_ALLOWED_ORIGINS` (comma separated)     | `upload.allowedOrigins`       |
 * | `CLOUDFLARE_STREAM_WATERMARK_UID`                         | `upload.watermarkUID`         |
 */
export const cloudflareOptionsFromEnv = (
	env: Env = process.env,
): CloudflareStreamOptions | null => {
	const accountId = envString(env.CLOUDFLARE_ACCOUNT_ID)
	if (accountId === undefined) {
		return null
	}
	const origins = env.CLOUDFLARE_STREAM_ALLOWED_ORIGINS?.split(',')
		.map((o) => o.trim())
		.filter(Boolean)
	const upload = stripUndefined({
		allowedOrigins: origins,
		directUploadMaxBytes: envNumber(env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES),
		maxDurationSeconds: envNumber(env.CLOUDFLARE_STREAM_MAX_DURATION_SECONDS),
		watermarkUID: envString(env.CLOUDFLARE_STREAM_WATERMARK_UID),
	})
	const webhookSecret = envString(env.CLOUDFLARE_STREAM_WEBHOOK_SECRET)
	return stripUndefined({
		accountId,
		analyticsToken: envString(env.CLOUDFLARE_STREAM_ANALYTICS_TOKEN),
		apiBaseUrl: envString(env.CLOUDFLARE_STREAM_API_BASE_URL),
		apiToken:
			envString(env.CLOUDFLARE_STREAM_API_TOKEN) ?? envString(env.CLOUDFLARE_API_TOKEN) ?? '',
		customerCode: envString(env.CLOUDFLARE_STREAM_CUSTOMER_CODE),
		deliveryBaseUrl: envString(env.CLOUDFLARE_STREAM_DELIVERY_BASE_URL),
		signedPlayback: envFlag(env.CLOUDFLARE_STREAM_SIGNED_PLAYBACK),
		signingKey: signingKeyFromEnv(env),
		upload: Object.keys(upload).length > 0 ? upload : undefined,
		webhook: webhookSecret === undefined ? undefined : { secret: webhookSecret },
	})
}
