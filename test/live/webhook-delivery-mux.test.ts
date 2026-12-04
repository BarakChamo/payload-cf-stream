/** Real Mux webhook delivery; see test/helpers/webhookDelivery.ts for how to run it. */
import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { MuxClient } from '../../src/providers/mux/client.js'
import { setupMuxPayload, type TestContext } from '../helpers/payload.js'
import { CREATOR, deliverySuite, LARGE, mux } from '../helpers/webhookDelivery.js'

deliverySuite(
  'Mux',
  'mux',
  Boolean(mux.secret && mux.tokenId && mux.tokenSecret),
  () =>
    setupMuxPayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: {
        apiBaseUrl: undefined,
        delivery: undefined,
        tokenId: mux.tokenId!,
        tokenSecret: mux.tokenSecret!,
        upload: { test: true },
        webhook: { secret: mux.secret! },
      },
    }) as unknown as Promise<TestContext>,
  async (upload) => {
    if (upload.protocol !== 'put-chunked') {
      throw new Error(`expected put-chunked, got ${upload.protocol}`)
    }
    await new ChunkedUpload({ chunkSize: 256 * 1024, file: new Blob([LARGE]), url: upload.url }).start()
  },
  async (doc) => {
    const client = new MuxClient({ tokenId: mux.tokenId!, tokenSecret: mux.tokenSecret! })
    if (doc.assetId) {
      await client.deleteAsset(String(doc.assetId))
    } else if (doc.uploadId) {
      await client.cancelUpload(String(doc.uploadId))
    }
  },
)
