import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'
import { videoBlockReferences, videoField, videoOptionsFromEnv, videoPlugin } from 'payload-video-streaming'

import { devUser } from './helpers/credentials.js'
import { loadDevEnv } from './helpers/env.js'
import { devProvider, fakeProvider } from './helpers/fake.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))

loadDevEnv()
process.env.ROOT_DIR ||= dirname

/**
 * Local development config – no containers needed:
 * - SQLite file database (dev/dev.db)
 * - every provider configured in .env (`CLOUDFLARE_*`, `MUX_*`, `BUNNY_*`), unless `VIDEO_FAKE=1`;
 *   `VIDEO_PROVIDER` picks the default for new uploads
 * - otherwise the fake of `VIDEO_PROVIDER` (default `cloudflare`), started by scripts/dev.ts
 */
const provider = devProvider()

// The frontend example routes are public, so this app lets anyone read videos. That's this app's
// choice: the plugin leaves access to you (default: logged-in users only). Private videos stay
// protected by signed playback (`signedPlayback`) and `access.playback`.
const publicVideos = { access: { read: () => true } }

// Lets the E2E suite force resumable (tus) uploads with small files.
const directUploadMaxBytes = process.env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES
  ? Number(process.env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES)
  : undefined
const cloudflareOverrides = directUploadMaxBytes !== undefined ? { upload: { directUploadMaxBytes } } : {}
// Lets the E2E suite send Mux uploads in several Content-Range chunks with small files.
const muxChunkSize = process.env.MUX_UPLOAD_CHUNK_SIZE ? Number(process.env.MUX_UPLOAD_CHUNK_SIZE) : undefined
const muxOverrides = muxChunkSize ? { upload: { chunkSize: muxChunkSize } } : {}
const providerOverrides = provider === 'cloudflare' ? cloudflareOverrides : provider === 'mux' ? muxOverrides : {}

const fromEnv =
  process.env.VIDEO_FAKE === '1'
    ? null
    : videoOptionsFromEnv({ cloudflare: cloudflareOverrides, collection: publicVideos, mux: muxOverrides, videoBlock: true })
// With several accounts in .env, VIDEO_PROVIDER picks where new uploads go (the E2E suite relies on it).
if (fromEnv && process.env.VIDEO_PROVIDER && fromEnv.providers.some((p) => p.id === process.env.VIDEO_PROVIDER)) {
  fromEnv.defaultProvider = process.env.VIDEO_PROVIDER
}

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
      fields: [{ name: 'title', type: 'text' }, videoField({ name: 'video' })],
    },
    {
      // Video blocks in a layout builder and in rich text; rendered by the routes in app/(frontend).
      slug: 'pages',
      access: { read: () => true },
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        videoField({ name: 'heroVideo', label: 'Hero video' }),
        { name: 'layout', type: 'blocks', ...videoBlockReferences('video') },
        {
          name: 'content',
          type: 'richText',
          editor: lexicalEditor({
            features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['video'] as never })],
          }),
        },
      ],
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
    videoPlugin(
      fromEnv?.providers.length
        ? fromEnv
        : { collection: publicVideos, providers: [await fakeProvider(provider, providerOverrides)], videoBlock: true },
    ),
  ],
  secret: process.env.PAYLOAD_SECRET || 'dev-secret-change-me',
  telemetry: false,
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})
