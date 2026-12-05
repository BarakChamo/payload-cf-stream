/**
 * @description Shared by the live Cloudflare Stream tests (live*.test.ts): credentials from the
 * environment (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_STREAM_API_TOKEN), a readiness poll and the
 * provider options for a Payload instance on the real account.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import type { StreamClient } from '../../src/providers/cloudflare/client.js'
import type { StreamVideo } from '../../src/providers/cloudflare/types.js'
import { defined } from '../helpers/defined.js'
import { hasEnv, pollStatus } from './live.shared.js'

export const enabled = hasEnv('CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN')

/** @description The account credentials; only called by suites gated on `enabled`. */
export const credentials = (): { accountId: string; apiToken: string } => ({
	accountId: defined(process.env.CLOUDFLARE_ACCOUNT_ID, 'CLOUDFLARE_ACCOUNT_ID'),
	apiToken: defined(process.env.CLOUDFLARE_STREAM_API_TOKEN, 'CLOUDFLARE_STREAM_API_TOKEN'),
})

/** @description Provider options for a Payload instance on the real account instead of the fake. */
export const realProviderOptions = () => ({
	...credentials(),
	apiBaseUrl: undefined,
	deliveryBaseUrl: undefined,
	upload: { maxDurationSeconds: 60 },
})

/** @description Edge caches may serve the previous state for a few seconds after a settings change. */
export const pollCloudflare = async (url: string, expected: number[]): Promise<number> =>
	pollStatus(url, expected, 90_000)

export const waitReady = async (
	client: StreamClient,
	uid: string,
	timeoutMs = 300_000,
): Promise<StreamVideo> => {
	const start = Date.now()
	while (Date.now() - start < timeoutMs) {
		const video = await client.getVideo(uid)
		if (video.status?.state === 'error') {
			throw new Error(
				`Video ${uid} failed: ${video.status.errorReasonCode} ${video.status.errorReasonText}`,
			)
		}
		if (video.readyToStream === true) {
			return video
		}
		await sleep(3000)
	}
	throw new Error(`Video ${uid} not ready after ${timeoutMs}ms`)
}
