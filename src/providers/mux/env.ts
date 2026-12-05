import { envFlag } from '../../utils/envFlag.js'
import type { Env } from '../envHelpers.js'
import { envNumber, envString, stripUndefined } from '../envHelpers.js'
import type { MuxVideoOptions } from './options.js'

const uploadFromEnv = (env: Env): NonNullable<MuxVideoOptions['upload']> => {
	const quality = env.MUX_VIDEO_QUALITY
	return stripUndefined({
		corsOrigin: envString(env.MUX_UPLOAD_CORS_ORIGIN),
		test: envFlag(env.MUX_TEST_ASSETS),
		timeoutSeconds: envNumber(env.MUX_UPLOAD_TIMEOUT_SECONDS),
		videoQuality:
			quality === 'basic' || quality === 'plus' || quality === 'premium' ? quality : undefined,
	})
}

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
	const tokenId = envString(env.MUX_TOKEN_ID)
	if (tokenId === undefined) {
		return null
	}
	const upload = uploadFromEnv(env)
	const keyId = envString(env.MUX_SIGNING_KEY_ID)
	const privateKey = envString(env.MUX_SIGNING_KEY_PRIVATE)
	const dataEnvKey = envString(env.MUX_DATA_ENV_KEY)
	const playbackRestrictionId = envString(env.MUX_PLAYBACK_RESTRICTION_ID)
	const webhookSecret = envString(env.MUX_WEBHOOK_SECRET)
	return stripUndefined({
		apiBaseUrl: envString(env.MUX_API_BASE_URL),
		data: dataEnvKey === undefined ? undefined : { envKey: dataEnvKey },
		playback: playbackRestrictionId === undefined ? undefined : { playbackRestrictionId },
		signedPlayback: envFlag(env.MUX_SIGNED_PLAYBACK),
		signingKey: keyId !== undefined && privateKey !== undefined ? { keyId, privateKey } : undefined,
		tokenId,
		tokenSecret: envString(env.MUX_TOKEN_SECRET) ?? '',
		upload: Object.keys(upload).length > 0 ? upload : undefined,
		webhook: webhookSecret === undefined ? undefined : { secret: webhookSecret },
	})
}
