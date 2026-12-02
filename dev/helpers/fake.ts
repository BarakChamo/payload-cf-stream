/**
 * The fake provider started by `npm run dev` (see scripts/dev.ts). It runs as its own process so it
 * survives Next.js worker restarts; this builds the provider factory options that point at it.
 */
import { FAKE_PROVIDERS, type FakeProviderId, isFakeProviderId } from 'payload-video-streaming/testing'

/** `VIDEO_PROVIDER` (default `cloudflare`). */
export const devProvider = (): FakeProviderId => {
  const id = process.env.VIDEO_PROVIDER || 'cloudflare'
  if (!isFakeProviderId(id)) {
    throw new Error(`VIDEO_PROVIDER=${id} is not a known provider (${Object.keys(FAKE_PROVIDERS).join(', ')})`)
  }
  return id
}

/** The provider, pointed at the running fake. */
export const fakeProvider = (provider: FakeProviderId, overrides: object = {}) => {
  // Behind portless the fake has a named URL (see scripts/dev.ts); otherwise it's on a local port.
  const url = process.env.VIDEO_FAKE_PUBLIC_URL || `http://127.0.0.1:${Number(process.env.VIDEO_FAKE_PORT || 4870)}`
  const entry = FAKE_PROVIDERS[provider]
  return entry.provider(entry.optionsForUrl(url), overrides)
}
