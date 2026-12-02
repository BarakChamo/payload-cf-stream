import type { CollectionConfig, Config, Payload, SanitizedConfig } from 'payload'

import { buildConfig, getPayload, handleEndpoints } from 'payload'

import type { ProviderCapabilities, VideoProvider } from '../../src/core/provider.js'
import type { BunnyStreamProvider } from '../../src/providers/bunny/provider.js'
import type { CloudflareStreamProvider } from '../../src/providers/cloudflare/provider.js'
import type { FakeBunnyStream } from '../../src/testing/bunny.js'
import type { MuxVideoProvider } from '../../src/providers/mux/provider.js'
import type { FakeCloudflareStream } from '../../src/testing/cloudflare.js'
import type { FakeMux } from '../../src/testing/mux.js'
import type { FakeProviderServer, FakeServerOptions } from '../../src/testing/types.js'
import type { VideoDoc, VideoPluginOptions } from '../../src/types.js'

import { videoField, videoPlugin } from '../../src/index.js'
import { FAKE_PROVIDERS, type FakeProviderId, isFakeProviderId } from '../../src/testing/index.js'
import { createTestDatabase, type TestDB } from './db.js'

export const SERVER_URL = 'http://localhost:3000'
export const SLUG = 'videos' as const
export const SKIP_SYNC = { videoSkipSync: true }

/**
 * The provider the provider-neutral suites run against: `TEST_PROVIDER=cloudflare|mux|bunny`
 * (default `cloudflare`). Each needs an entry in `FAKE_PROVIDERS` (src/testing/index.ts).
 */
export const testProvider = (): FakeProviderId => {
  const value = (process.env.TEST_PROVIDER ?? 'cloudflare').toLowerCase()
  if (!isFakeProviderId(value)) {
    throw new Error(`TEST_PROVIDER=${value} has no fake provider (available: ${Object.keys(FAKE_PROVIDERS).join(', ')})`)
  }
  return value
}

/** A provider instance pointed nowhere, for config-level tests that never call it. */
export const offlineProvider = (provider: FakeProviderId = testProvider(), overrides: object = {}): VideoProvider =>
  FAKE_PROVIDERS[provider].provider(FAKE_PROVIDERS[provider].optionsForUrl('http://127.0.0.1:9'), overrides)

/** What the selected test provider supports, known before any test runs (for `it.skipIf`). */
export const CAPABILITIES: ProviderCapabilities = offlineProvider().capabilities

export const USERS = {
  admin: { email: 'admin@example.com', password: 'password-admin', role: 'admin' },
  editor: { email: 'editor@example.com', password: 'password-editor', role: 'editor' },
  viewer: { email: 'viewer@example.com', password: 'password-viewer', role: 'viewer' },
} as const

type Role = keyof typeof USERS

const isRole =
  (...roles: string[]) =>
  ({ req }: { req: { user?: unknown } }) =>
    roles.includes(String((req.user as null | { role?: string })?.role))

export const Users: CollectionConfig = {
  slug: 'users',
  auth: true,
  fields: [
    {
      name: 'role',
      type: 'select',
      defaultValue: 'viewer',
      options: ['admin', 'editor', 'viewer'],
    },
  ],
}

export const Posts: CollectionConfig = {
  slug: 'posts',
  access: { read: () => true },
  fields: [{ name: 'title', type: 'text' }, videoField({ name: 'video' })],
}

export type TestContext<F extends FakeProviderServer<object> = FakeProviderServer<object>, P extends VideoProvider = VideoProvider> = {
  /** Calls the REST API through Payload's real request pipeline. */
  api: (
    method: string,
    path: string,
    options?: { as?: Role; body?: BodyInit | object; headers?: Record<string, string> },
  ) => Promise<Response>
  cleanup: () => Promise<void>
  config: SanitizedConfig
  db: TestDB
  fake: F
  payload: Payload
  /** The provider instance the plugin uses. */
  provider: P
  /** Its id, e.g. `cloudflare`. */
  providerId: string
  tokens: Record<Role, string>
}

export type SetupOptions = {
  /** Extra top-level Payload config (e.g. `jobs`). */
  configOverrides?: Partial<Config>
  db?: TestDB
  fakeOptions?: FakeServerOptions
  /** Plugin options (anything but `providers`, which the harness builds). */
  pluginOptions?: Partial<VideoPluginOptions>
  /** Provider factory options merged over the fake's (can use the fake, e.g. `fake.webhookOptions()`). */
  providerOptions?: ((fake: FakeProviderServer<object>) => object) | object
  /** Extra providers configured next to the test provider. */
  extraProviders?: VideoProvider[]
}

const setup = async <F extends FakeProviderServer<object>, P extends VideoProvider>(
  providerId: FakeProviderId,
  { configOverrides = {}, db, extraProviders = [], fakeOptions, pluginOptions = {}, providerOptions = {} }: SetupOptions,
): Promise<TestContext<F, P>> => {
  const entry = FAKE_PROVIDERS[providerId]
  const fake = (await entry.create({ processingDelayMs: 50, ...fakeOptions }).start()) as unknown as F
  const overrides = typeof providerOptions === 'function' ? providerOptions(fake) : providerOptions
  const provider = entry.provider(fake.providerOptions, overrides) as unknown as P
  const database = await createTestDatabase(db)

  const config = await buildConfig({
    admin: { user: 'users' },
    collections: [Users, Posts],
    db: database.adapter,
    plugins: [
      videoPlugin({
        collection: {
          override: (collection) => ({
            ...collection,
            access: {
              create: isRole('admin', 'editor'),
              delete: isRole('admin'),
              read: () => true,
              update: isRole('admin', 'editor'),
            },
          }),
        },
        ...pluginOptions,
        providers: [provider, ...extraProviders],
      }),
    ],
    secret: process.env.PAYLOAD_SECRET || 'test-secret',
    serverURL: SERVER_URL,
    telemetry: false,
    typescript: { autoGenerate: false },
    ...configOverrides,
  })

  // Default cache key on purpose: `handleEndpoints({ config })` resolves Payload via `getPayload({ config })`,
  // so both must share the same cached instance (each vitest file runs in its own worker).
  const payload = await getPayload({ config })

  const tokens = {} as Record<Role, string>
  for (const [role, user] of Object.entries(USERS) as [Role, (typeof USERS)[Role]][]) {
    await payload.create({ collection: 'users', data: user as never, overrideAccess: true })
    const result = await payload.login({
      collection: 'users',
      data: { email: user.email, password: user.password },
      overrideAccess: true,
    })
    tokens[role] = result.token!
  }

  const api: TestContext['api'] = async (method, path, options = {}) => {
    const headers: Record<string, string> = { ...options.headers }
    let body: BodyInit | undefined
    if (options.body !== undefined) {
      if (
        typeof options.body === 'string' ||
        options.body instanceof FormData ||
        options.body instanceof Blob ||
        options.body instanceof URLSearchParams
      ) {
        body = options.body
      } else {
        body = JSON.stringify(options.body)
        headers['content-type'] ??= 'application/json'
      }
    }
    if (options.as) {
      headers.authorization = `JWT ${tokens[options.as]}`
    }
    const request = new Request(`${SERVER_URL}/api${path}`, { body, headers, method })
    return handleEndpoints({ config: payload.config, request })
  }

  return {
    api,
    cleanup: async () => {
      type PgClient = { on?: (e: string, fn: () => void) => void }
      type Pool = {
        _clients?: PgClient[]
        end?: () => Promise<void>
        on?: (e: string, fn: () => void) => void
        totalCount?: number
      }
      const pool = (payload.db as { pool?: Pool }).pool
      // Postgres: idle clients get "terminating connection due to administrator command" when the
      // throwaway server stops – swallow those so they don't surface as unhandled errors.
      pool?.on?.('error', () => undefined)
      for (const client of pool?._clients ?? []) {
        client.on?.('error', () => undefined)
      }
      await payload.destroy().catch(() => undefined)
      await pool?.end?.().catch(() => undefined)
      for (let i = 0; i < 100 && (pool?.totalCount ?? 0) > 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      await fake.stop()
      await database.cleanup()
    },
    config: payload.config,
    db: database.kind,
    fake,
    payload,
    provider,
    providerId: provider.id,
    tokens,
  }
}

/**
 * Boots a real Payload instance (with the plugin) against a throwaway local database and the fake of
 * the provider selected by `TEST_PROVIDER`.
 */
export const setupTestPayload = (options: SetupOptions = {}): Promise<TestContext> => setup(testProvider(), options)

/** Like `setupTestPayload`, always with Cloudflare Stream (for the Cloudflare-specific suites). */
export const setupCloudflarePayload = (
  options: SetupOptions = {},
): Promise<TestContext<FakeCloudflareStream, CloudflareStreamProvider>> => setup('cloudflare', options)

/** Like `setupTestPayload`, always with Bunny Stream (for the Bunny-specific suites). */
export const setupBunnyPayload = (options: SetupOptions = {}): Promise<TestContext<FakeBunnyStream, BunnyStreamProvider>> =>
  setup('bunny', options)
/** Like `setupTestPayload`, always with Mux (for the Mux-specific suites). */
export const setupMuxPayload = (options: SetupOptions = {}): Promise<TestContext<FakeMux, MuxVideoProvider>> => setup('mux', options)

/** Creates an asset in the fake and a document tracking it (without calling the provider). */
export const createVideoDoc = async (
  ctx: TestContext<FakeProviderServer<object>, VideoProvider>,
  data: Partial<VideoDoc> = {},
): Promise<{ assetId: string; doc: VideoDoc }> => {
  const status = data.status ?? 'ready'
  const { assetId, playbackId } = ctx.fake.addAsset({ signedPlayback: Boolean(data.signedPlayback), status })
  const doc = (await ctx.payload.create({
    collection: SLUG,
    context: SKIP_SYNC,
    data: {
      assetId,
      ...(playbackId ? { playbackId } : {}),
      provider: ctx.providerId,
      readyToStream: status === 'ready',
      status,
      title: 'v',
      ...data,
    } as never,
    overrideAccess: true,
  })) as unknown as VideoDoc
  return { assetId, doc }
}

type UploadLike = { assetId?: null | string; upload: { ref: { assetId?: null | string; uploadId?: null | string } } }

/**
 * The asset behind an upload result (`POST /upload` or `createUpload`). Providers that create the asset
 * up front (Cloudflare) already have it; two-step providers (Mux) get the file delivered first.
 */
export const assetOf = (ctx: TestContext<FakeProviderServer<object>, VideoProvider>, upload: UploadLike): string =>
  upload.assetId ?? upload.upload.ref.assetId ?? ctx.fake.simulateUpload(upload.upload.ref).assetId

/** The id a fake knows a pending upload by: its asset id, or (two-step providers) its upload id. */
export const pendingId = (upload: UploadLike): string => (upload.assetId ?? upload.upload.ref.assetId ?? upload.upload.ref.uploadId)!

export const getDoc = (ctx: TestContext<FakeProviderServer<object>, VideoProvider>, id: number | string) =>
  ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }) as unknown as Promise<Record<string, any> & VideoDoc>

/** Polls until `fn` returns a truthy value. */
export const waitFor = async <T>(fn: () => Promise<T> | T, { interval = 25, timeout = 5000 } = {}): Promise<T> => {
  const start = Date.now()
  let last: T
  do {
    last = await fn()
    if (last) {
      return last
    }
    await new Promise((r) => setTimeout(r, interval))
  } while (Date.now() - start < timeout)
  throw new Error(`waitFor timed out after ${timeout}ms (last value: ${JSON.stringify(last)})`)
}
