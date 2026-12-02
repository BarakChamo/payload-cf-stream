/**
 * Fake providers by id, so tests, the dev app and the fake CLI can pick one with a single switch
 * (`TEST_PROVIDER`, `VIDEO_PROVIDER`, `--provider`). Adding a provider means adding one entry here.
 */
import type { VideoProvider } from '../core/provider.js'
import type { FakeProviderServer, FakeServerOptions } from './types.js'

import { bunnyStream } from '../providers/bunny/provider.js'
import { cloudflareStream } from '../providers/cloudflare/provider.js'
import { FakeBunnyStream } from './bunny.js'
import { FakeCloudflareStream } from './cloudflare.js'

export type FakeProviderEntry = {
  /** Creates (but doesn't start) a fake server. */
  create(options?: FakeServerOptions): FakeProviderServer<object>
  /** The provider factory's options for a fake running at `url` (e.g. in another process). */
  optionsForUrl(url: string): object
  /** Creates the real provider, pointed at a fake, with extra options merged in. */
  provider(options: object, overrides?: object): VideoProvider
}

export const FAKE_PROVIDERS = {
  cloudflare: {
    create: (options?: FakeServerOptions) => new FakeCloudflareStream(options),
    optionsForUrl: (url: string) => FakeCloudflareStream.optionsForUrl(url),
    provider: (options: object, overrides: object = {}) =>
      cloudflareStream({ ...(options as Parameters<typeof cloudflareStream>[0]), ...overrides }),
  },
  bunny: {
    create: (options?: FakeServerOptions) => new FakeBunnyStream(options),
    optionsForUrl: (url: string) => FakeBunnyStream.optionsForUrl(url),
    provider: (options: object, overrides: object = {}) => bunnyStream({ ...(options as Parameters<typeof bunnyStream>[0]), ...overrides }),
  },
} satisfies Record<string, FakeProviderEntry>

export type FakeProviderId = keyof typeof FAKE_PROVIDERS

export const FAKE_PROVIDER_IDS = Object.keys(FAKE_PROVIDERS) as FakeProviderId[]

export const isFakeProviderId = (value: unknown): value is FakeProviderId =>
  typeof value === 'string' && Object.hasOwn(FAKE_PROVIDERS, value)

/** Starts the fake for a provider. Remember to `await fake.stop()`. */
export const startFake = (provider: FakeProviderId, options?: FakeServerOptions): Promise<FakeProviderServer<object>> =>
  FAKE_PROVIDERS[provider].create(options).start()
