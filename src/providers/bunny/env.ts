import { envFlag } from '../../utils/envFlag.js'
import type { Env } from '../envHelpers.js'
import { envString, stripUndefined } from '../envHelpers.js'
import type { BunnyStreamOptions } from './options.js'
/**
 * @description Bunny Stream options from environment variables, or `null` when
 * `BUNNY_STREAM_LIBRARY_ID` isn't set.
 *
 * | Variable                       | Option                                                 |
 * | ------------------------------ | ------------------------------------------------------ |
 * | `BUNNY_STREAM_LIBRARY_ID`      | `libraryId`                                            |
 * | `BUNNY_STREAM_API_KEY`         | `apiKey`                                               |
 * | `BUNNY_STREAM_CDN_HOSTNAME`    | `cdnHostname`                                          |
 * | `BUNNY_STREAM_TOKEN_KEY`       | `embedTokenKey` (embed view token authentication)      |
 * | `BUNNY_CDN_TOKEN_KEY`          | `cdnTokenKey` (CDN token authentication)               |
 * | `BUNNY_STREAM_SIGNED_PLAYBACK` | `signedPlayback` (default: on when a token key is set) |
 * | `BUNNY_STREAM_WEBHOOK_SECRET`  | `webhookSecret` (the library's Read-Only API key)      |
 * | `BUNNY_STREAM_COLLECTION_ID`   | `collectionId`                                         |
 * | `BUNNY_STREAM_API_BASE_URL`    | `apiBaseUrl`                                           |
 */
export const bunnyOptionsFromEnv = (env: Env = process.env): BunnyStreamOptions | null => {
	const libraryId = envString(env.BUNNY_STREAM_LIBRARY_ID)
	if (libraryId === undefined) {
		return null
	}
	return stripUndefined({
		apiBaseUrl: envString(env.BUNNY_STREAM_API_BASE_URL),
		apiKey: envString(env.BUNNY_STREAM_API_KEY) ?? '',
		cdnHostname: envString(env.BUNNY_STREAM_CDN_HOSTNAME) ?? '',
		cdnTokenKey: envString(env.BUNNY_CDN_TOKEN_KEY),
		collectionId: envString(env.BUNNY_STREAM_COLLECTION_ID),
		embedTokenKey: envString(env.BUNNY_STREAM_TOKEN_KEY),
		libraryId,
		signedPlayback: envFlag(env.BUNNY_STREAM_SIGNED_PLAYBACK),
		webhookSecret: envString(env.BUNNY_STREAM_WEBHOOK_SECRET),
	})
}
