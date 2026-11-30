import type { CollectionConfig, Config, Payload, SanitizedConfig } from 'payload'

import { buildConfig, getPayload, handleEndpoints } from 'payload'

import type { CFStreamPluginOptions } from '../../src/types.js'

import { cfStreamPlugin, cfStreamVideoField } from '../../src/index.js'
import { FakeStream, type FakeStreamOptions } from '../../src/testing/fakeStream.js'
import { createTestDatabase, type TestDB } from './db.js'

export const SERVER_URL = 'http://localhost:3000'

export const USERS = {
  admin: { email: 'admin@example.com', password: 'password-admin', role: 'admin' },
  editor: { email: 'editor@example.com', password: 'password-editor', role: 'editor' },
  viewer: { email: 'viewer@example.com', password: 'password-viewer', role: 'viewer' },
} as const

type Role = keyof typeof USERS

const isRole =
  (...roles: string[]) =>
  ({ req }: { req: { user?: unknown } }) =>
    roles.includes(String((req.user as { role?: string } | null)?.role))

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
  fields: [{ name: 'title', type: 'text' }, cfStreamVideoField({ name: 'video' })],
}

export type TestContext = {
  /** Calls the REST API through Payload's real request pipeline. */
  api: (
    method: string,
    path: string,
    options?: { as?: Role; body?: BodyInit | object; headers?: Record<string, string> },
  ) => Promise<Response>
  cleanup: () => Promise<void>
  config: SanitizedConfig
  db: TestDB
  fake: FakeStream
  payload: Payload
  tokens: Record<Role, string>
}

/**
 * Boots a real Payload instance (with the plugin) against a throwaway local database and the
 * fake Cloudflare Stream server.
 */
export const setupTestPayload = async ({
  configOverrides = {},
  db,
  fakeOptions,
  pluginOptions = {},
}: {
  /** Extra top-level Payload config (e.g. `jobs`). */
  configOverrides?: Partial<Config>
  db?: TestDB
  fakeOptions?: FakeStreamOptions
  pluginOptions?: Partial<CFStreamPluginOptions>
} = {}): Promise<TestContext> => {
  const fake = await new FakeStream({ processingDelayMs: 50, ...fakeOptions }).start()
  const database = await createTestDatabase(db)

  const config = await buildConfig({
    admin: { user: 'users' },
    collections: [Users, Posts],
    db: database.adapter,
    plugins: [
      cfStreamPlugin({
        accountId: fake.accountId,
        apiBaseUrl: fake.apiBaseUrl,
        apiToken: fake.apiToken,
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
        deliveryBaseUrl: fake.deliveryBaseUrl,
        ...pluginOptions,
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
    tokens,
  }
}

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
