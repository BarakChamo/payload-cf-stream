export type FakeStreamEndpoint = {
  accountId: string
  apiBaseUrl: string
  apiToken: string
  deliveryBaseUrl: string
}

/**
 * Connection details for the fake Cloudflare Stream server started by `npm run dev`
 * (see scripts/dev.ts). It runs as its own process so it survives Next.js worker restarts.
 */
export const getFakeStream = (): FakeStreamEndpoint => {
  const url = `http://127.0.0.1:${Number(process.env.CF_STREAM_FAKE_PORT || 4870)}`
  return {
    accountId: 'fake-account',
    apiBaseUrl: `${url}/client/v4`,
    apiToken: 'fake-token',
    deliveryBaseUrl: `${url}/delivery`,
  }
}
