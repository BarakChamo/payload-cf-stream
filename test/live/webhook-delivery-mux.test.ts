/**
 * @description Real Mux webhook delivery; see test/live/webhookDelivery.shared.ts for how to run
 * it.
 */
import { describe } from 'vitest'

import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { MuxClient } from '../../src/providers/mux/client.js'
import { defined } from '../helpers/defined.js'
import { setupMuxPayload } from '../helpers/payload.js'
import { CREATOR, hasEnv } from './live.shared.js'
import { deliverySuite } from './webhookDelivery.shared.js'

const credentials = () => ({
	tokenId: defined(process.env.MUX_TOKEN_ID, 'MUX_TOKEN_ID'),
	tokenSecret: defined(process.env.MUX_TOKEN_SECRET, 'MUX_TOKEN_SECRET'),
})

const { enabled, suite, title } = deliverySuite({
	cleanup: async (doc) => {
		const client = new MuxClient(credentials())
		if (typeof doc.assetId === 'string' && doc.assetId !== '') {
			await client.deleteAsset(doc.assetId)
		} else if (typeof doc.uploadId === 'string' && doc.uploadId !== '') {
			await client.cancelUpload(doc.uploadId)
		}
	},
	enabled: hasEnv('MUX_WEBHOOK_SECRET', 'MUX_TOKEN_ID', 'MUX_TOKEN_SECRET'),
	name: 'Mux',
	providerId: 'mux',
	send: async (upload, file) => {
		if (upload.protocol !== 'put-chunked') {
			throw new Error(`expected put-chunked, got ${upload.protocol}`)
		}
		await new ChunkedUpload({
			chunkSize: 256 * 1024,
			file: new Blob([file]),
			url: upload.url,
		}).start()
	},
	setup: async () =>
		setupMuxPayload({
			pluginOptions: { upload: { creator: () => CREATOR } },
			providerOptions: {
				...credentials(),
				apiBaseUrl: undefined,
				delivery: undefined,
				upload: { test: true },
				webhook: { secret: defined(process.env.MUX_WEBHOOK_SECRET, 'MUX_WEBHOOK_SECRET') },
			},
		}),
})

describe.skipIf(!enabled)(title, () => {
	suite()
})
