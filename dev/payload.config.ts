import { sqliteAdapter } from '@payloadcms/db-sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'
import { cfStreamOptionsFromEnv, cfStreamPlugin, cfStreamVideoField } from 'payload-cf-stream'

import { devUser } from './helpers/credentials.js'
import { loadDevEnv } from './helpers/env.js'
import { getFakeStream } from './helpers/fake.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))

loadDevEnv()
process.env.ROOT_DIR ||= dirname

/**
 * Local development config – no containers needed:
 * - SQLite file database (dev/dev.db)
 * - Real Cloudflare Stream when CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_STREAM_API_TOKEN are set,
 *   otherwise (or with CF_STREAM_FAKE=1) the built-in fake Stream server.
 */
const useFake = process.env.CF_STREAM_FAKE === '1' || !process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_STREAM_API_TOKEN
const fake = useFake ? getFakeStream() : null

export default buildConfig({
  admin: {
    autoLogin: process.env.DEV_AUTOLOGIN === '0' ? false : { email: devUser.email, password: devUser.password },
    importMap: { baseDir: path.resolve(dirname) },
    user: 'users',
  },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      admin: { useAsTitle: 'title' },
      fields: [{ name: 'title', type: 'text' }, cfStreamVideoField({ name: 'video' })],
    },
  ],
  db: sqliteAdapter({
    client: { url: process.env.DATABASE_URL || `file:${path.resolve(dirname, process.env.DEV_DB_FILE || 'dev.db')}` },
  }),
  onInit: async (payload) => {
    const { totalDocs } = await payload.count({
      collection: 'users',
      overrideAccess: true,
      where: { email: { equals: devUser.email } },
    })
    if (!totalDocs) {
      await payload.create({ collection: 'users', data: devUser, overrideAccess: true })
    }
  },
  plugins: [
    cfStreamPlugin(
      fake
        ? {
            accountId: fake.accountId,
            apiBaseUrl: fake.apiBaseUrl,
            apiToken: fake.apiToken,
            deliveryBaseUrl: fake.deliveryBaseUrl,
            upload: {
              directUploadMaxBytes: Number(process.env.CF_STREAM_DIRECT_UPLOAD_MAX_BYTES ?? 200 * 1024 * 1024),
            },
          }
        : cfStreamOptionsFromEnv({
            upload: {
              directUploadMaxBytes: process.env.CF_STREAM_DIRECT_UPLOAD_MAX_BYTES
                ? Number(process.env.CF_STREAM_DIRECT_UPLOAD_MAX_BYTES)
                : undefined,
            },
          }),
    ),
  ],
  secret: process.env.PAYLOAD_SECRET || 'dev-secret-change-me',
  telemetry: false,
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})
