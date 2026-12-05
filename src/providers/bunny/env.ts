import { envFlag } from '../../utils/envFlag.js'
import type { BunnyStreamOptions } from './options.js'

type Env = Record<string, string | undefined>

const stripUndefined = <T extends object>(o: T): T =>
	Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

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
	if (!env.BUNNY_STREAM_LIBRARY_ID) {
		return null
	}
	return stripUndefined({
		apiBaseUrl: env.BUNNY_STREAM_API_BASE_URL || undefined,
		apiKey: env.BUNNY_STREAM_API_KEY || '',
		cdnHostname: env.BUNNY_STREAM_CDN_HOSTNAME || '',
		cdnTokenKey: env.BUNNY_CDN_TOKEN_KEY || undefined,
		collectionId: env.BUNNY_STREAM_COLLECTION_ID || undefined,
		embedTokenKey: env.BUNNY_STREAM_TOKEN_KEY || undefined,
		libraryId: env.BUNNY_STREAM_LIBRARY_ID,
		signedPlayback: envFlag(env.BUNNY_STREAM_SIGNED_PLAYBACK),
		webhookSecret: env.BUNNY_STREAM_WEBHOOK_SECRET || undefined,
	})
}
