/**
 * @description Real Bunny Stream webhook delivery; see test/live/webhookDelivery.shared.ts for how to
 * run it.
 */
import { Upload } from 'tus-js-client'
import { describe } from 'vitest'

import { BunnyStreamClient } from '../../src/providers/bunny/client.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import { defined } from '../helpers/defined.js'
import { setupBunnyPayload } from '../helpers/payload.js'
import { CREATOR, isSet } from './live.shared.js'
import { deliverySuite } from './webhookDelivery.shared.js'

const bunny = bunnyOptionsFromEnv()
const bunnySecret = process.env.BUNNY_STREAM_WEBHOOK_SECRET
const options = () => defined(bunny, 'Bunny Stream options')

const { enabled, suite, title } = deliverySuite({
	cleanup: async (doc) => {
		if (typeof doc.assetId === 'string' && doc.assetId !== '') {
			await new BunnyStreamClient({
				apiKey: options().apiKey,
				libraryId: String(options().libraryId),
			}).deleteVideo(doc.assetId)
		}
	},
	enabled:
		bunny !== null &&
		Boolean(bunny.libraryId) &&
		isSet(bunny.apiKey) &&
		isSet(bunny.cdnHostname) &&
		isSet(bunnySecret),
	name: 'Bunny Stream',
	providerId: 'bunny',
	send: async (upload, file) => {
		if (upload.protocol !== 'tus') {
			throw new Error(`expected tus, got ${upload.protocol}`)
		}
		await new Promise<void>((resolve, reject) => {
			new Upload(file, {
				endpoint: upload.endpoint,
				headers: upload.headers,
				metadata: { filetype: 'video/mp4', ...upload.metadata },
				onError: reject,
				onSuccess: () => {
					resolve()
				},
				retryDelays: [0, 1000, 3000],
			}).start()
		})
	},
	setup: async () =>
		setupBunnyPayload({
			pluginOptions: { upload: { creator: () => CREATOR } },
			providerOptions: {
				apiBaseUrl: undefined,
				apiKey: options().apiKey,
				cdnHostname: options().cdnHostname,
				embedBaseUrl: undefined,
				libraryId: options().libraryId,
				webhookSecret: defined(bunnySecret, 'BUNNY_STREAM_WEBHOOK_SECRET'),
			},
		}),
})

describe.skipIf(!enabled)(title, () => {
	suite()
})
