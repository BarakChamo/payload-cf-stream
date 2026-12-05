import { envFlag } from '../../utils/envFlag.js'
import type { CloudflareStreamOptions } from './options.js'

type Env = Record<string, string | undefined>

export const envNumber = (value: string | undefined): number | undefined => {
	if (value === undefined || value === '') {
		return undefined
	}
	const n = Number(value)
	return Number.isFinite(n) ? n : undefined
}

const stripUndefined = <T extends object>(o: T): T =>
	Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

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
	if (!env.CLOUDFLARE_ACCOUNT_ID) {
		return null
	}
	const keyId = env.CLOUDFLARE_STREAM_SIGNING_KEY_ID
	const pem = env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM
	const jwk = env.CLOUDFLARE_STREAM_SIGNING_KEY_JWK
	const origins = env.CLOUDFLARE_STREAM_ALLOWED_ORIGINS?.split(',')
		.map((o) => o.trim())
		.filter(Boolean)
	const upload = stripUndefined({
		allowedOrigins: origins,
		directUploadMaxBytes: envNumber(env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES),
		maxDurationSeconds: envNumber(env.CLOUDFLARE_STREAM_MAX_DURATION_SECONDS),
		watermarkUID: env.CLOUDFLARE_STREAM_WATERMARK_UID || undefined,
	})
	return stripUndefined({
		accountId: env.CLOUDFLARE_ACCOUNT_ID,
		analyticsToken: env.CLOUDFLARE_STREAM_ANALYTICS_TOKEN || undefined,
		apiBaseUrl: env.CLOUDFLARE_STREAM_API_BASE_URL || undefined,
		apiToken: env.CLOUDFLARE_STREAM_API_TOKEN || env.CLOUDFLARE_API_TOKEN || '',
		customerCode: env.CLOUDFLARE_STREAM_CUSTOMER_CODE || undefined,
		deliveryBaseUrl: env.CLOUDFLARE_STREAM_DELIVERY_BASE_URL || undefined,
		signedPlayback: envFlag(env.CLOUDFLARE_STREAM_SIGNED_PLAYBACK),
		signingKey:
			keyId && (pem || jwk)
				? stripUndefined({ jwk: jwk || undefined, keyId, pem: pem || undefined })
				: undefined,
		upload: Object.keys(upload).length > 0 ? upload : undefined,
		webhook: env.CLOUDFLARE_STREAM_WEBHOOK_SECRET
			? { secret: env.CLOUDFLARE_STREAM_WEBHOOK_SECRET }
			: undefined,
	})
}
