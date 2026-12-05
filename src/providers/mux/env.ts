import { envFlag } from '../../utils/envFlag.js'
import type { MuxVideoOptions } from './options.js'

type Env = Record<string, string | undefined>

const num = (value: string | undefined): number | undefined => {
	if (value === undefined || value === '') {
		return undefined
	}
	const n = Number(value)
	return Number.isFinite(n) ? n : undefined
}

const stripUndefined = <T extends object>(o: T): T =>
	Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

/**
 * @description Mux options from environment variables (Mux's documented names), or `null` when `MUX_TOKEN_ID`
 * isn't set.
 *
 * | Variable                                         | Option                           |
 * | ------------------------------------------------ | -------------------------------- |
 * | `MUX_TOKEN_ID`                                   | `tokenId`                        |
 * | `MUX_TOKEN_SECRET`                               | `tokenSecret`                    |
 * | `MUX_SIGNED_PLAYBACK`                            | `signedPlayback`                 |
 * | `MUX_SIGNING_KEY_ID` + `MUX_SIGNING_KEY_PRIVATE` | `signingKey`                     |
 * | `MUX_WEBHOOK_SECRET`                             | `webhook.secret`                 |
 * | `MUX_API_BASE_URL`                               | `apiBaseUrl`                     |
 * | `MUX_UPLOAD_CORS_ORIGIN`                         | `upload.corsOrigin`              |
 * | `MUX_VIDEO_QUALITY` (`basic`, `plus`, `premium`) | `upload.videoQuality`            |
 * | `MUX_UPLOAD_TIMEOUT_SECONDS`                     | `upload.timeoutSeconds`          |
 * | `MUX_TEST_ASSETS` (`1`/`true`)                   | `upload.test`                    |
 * | `MUX_PLAYBACK_RESTRICTION_ID`                    | `playback.playbackRestrictionId` |
 * | `MUX_DATA_ENV_KEY`                               | `data.envKey`                    |
 */
export const muxOptionsFromEnv = (env: Env = process.env): MuxVideoOptions | null => {
	if (!env.MUX_TOKEN_ID) {
		return null
	}
	const quality = env.MUX_VIDEO_QUALITY
	const upload = stripUndefined({
		corsOrigin: env.MUX_UPLOAD_CORS_ORIGIN || undefined,
		test: env.MUX_TEST_ASSETS
			? ['1', 'on', 'true', 'yes'].includes(env.MUX_TEST_ASSETS.toLowerCase())
			: undefined,
		timeoutSeconds: num(env.MUX_UPLOAD_TIMEOUT_SECONDS),
		videoQuality: (quality === 'basic' || quality === 'plus' || quality === 'premium'
			? quality
			: undefined) as 'basic' | 'plus' | 'premium' | undefined,
	})
	const keyId = env.MUX_SIGNING_KEY_ID
	const privateKey = env.MUX_SIGNING_KEY_PRIVATE
	return stripUndefined({
		apiBaseUrl: env.MUX_API_BASE_URL || undefined,
		data: env.MUX_DATA_ENV_KEY ? { envKey: env.MUX_DATA_ENV_KEY } : undefined,
		playback: env.MUX_PLAYBACK_RESTRICTION_ID
			? { playbackRestrictionId: env.MUX_PLAYBACK_RESTRICTION_ID }
			: undefined,
		signedPlayback: envFlag(env.MUX_SIGNED_PLAYBACK),
		signingKey: keyId && privateKey ? { keyId, privateKey } : undefined,
		tokenId: env.MUX_TOKEN_ID,
		tokenSecret: env.MUX_TOKEN_SECRET || '',
		upload: Object.keys(upload).length ? upload : undefined,
		webhook: env.MUX_WEBHOOK_SECRET ? { secret: env.MUX_WEBHOOK_SECRET } : undefined,
	})
}
