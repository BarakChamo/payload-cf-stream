import { expect, it } from 'vitest'

import { StreamClient } from '../../src/cloudflare/client.js'
import { startFakeStream } from '../../src/testing/fakeStream.js'

it('hands out URLs on the configured public URL (e.g. behind portless)', async () => {
  const fake = await startFakeStream({ publicUrl: 'http://fake.myapp.localhost/' })
  try {
    expect(fake.apiBaseUrl).toBe('http://fake.myapp.localhost/client/v4')
    expect(fake.deliveryBaseUrl).toBe('http://fake.myapp.localhost/delivery')
    // The server itself still listens locally; talk to it directly.
    const local = (fake as unknown as { server: { address: () => { port: number } } }).server.address().port
    const client = new StreamClient({
      accountId: fake.accountId,
      apiBaseUrl: `http://127.0.0.1:${local}/client/v4`,
      apiToken: fake.apiToken,
    })
    const { uid, uploadURL } = await client.createDirectUpload({ maxDurationSeconds: 60 })
    expect(uploadURL).toBe(`http://fake.myapp.localhost/upload/${uid}`)
    expect((await client.getVideo(uid)).preview).toBe(`http://fake.myapp.localhost/delivery/${uid}/watch`)
  } finally {
    await fake.stop()
  }
})
