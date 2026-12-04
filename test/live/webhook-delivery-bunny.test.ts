/** Real Bunny Stream webhook delivery; see test/helpers/webhookDelivery.ts for how to run it. */
import * as tus from 'tus-js-client'

import { BunnyStreamClient } from '../../src/providers/bunny/client.js'
import { setupBunnyPayload, type TestContext } from '../helpers/payload.js'
import { bunny, bunnySecret, CREATOR, deliverySuite, SMALL } from '../helpers/webhookDelivery.js'

deliverySuite(
  'Bunny Stream',
  'bunny',
  Boolean(bunny?.libraryId && bunny.apiKey && bunny.cdnHostname && bunnySecret),
  () =>
    setupBunnyPayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: {
        apiBaseUrl: undefined,
        apiKey: bunny!.apiKey,
        cdnHostname: bunny!.cdnHostname,
        embedBaseUrl: undefined,
        libraryId: bunny!.libraryId,
        webhookSecret: bunnySecret!,
      },
    }) as unknown as Promise<TestContext>,
  async (upload) => {
    if (upload.protocol !== 'tus') {
      throw new Error(`expected tus, got ${upload.protocol}`)
    }
    await new Promise<void>((resolve, reject) => {
      new tus.Upload(SMALL, {
        endpoint: upload.endpoint,
        headers: upload.headers,
        metadata: { filetype: 'video/mp4', ...upload.metadata },
        onError: reject,
        onSuccess: () => resolve(),
        retryDelays: [0, 1000, 3000],
      }).start()
    })
  },
  async (doc) => {
    if (doc.assetId) {
      await new BunnyStreamClient({ apiKey: bunny!.apiKey, libraryId: String(bunny!.libraryId) }).deleteVideo(String(doc.assetId))
    }
  },
)
