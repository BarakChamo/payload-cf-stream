/**
 * Minimal setup: a videos collection backed by Cloudflare Stream, referenced from a `posts` collection.
 *
 * Env: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN (Account → Stream → Edit), PAYLOAD_SECRET.
 * Any database adapter works; SQLite keeps the example self-contained.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { cfStreamOptionsFromEnv, cfStreamPlugin, cfStreamVideoField } from 'payload-cf-stream'

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        // A relationship to the plugin's `cf-stream-videos` collection. Read with depth >= 1 to get
        // `heroVideo.playback.urls` (HLS, DASH, iframe, thumbnail…).
        cfStreamVideoField({ name: 'heroVideo', label: 'Hero video' }),
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./basic.db' } }),
  plugins: [
    // Reads CLOUDFLARE_* variables; anything passed here wins.
    cfStreamPlugin(cfStreamOptionsFromEnv({ collection: { adminGroup: 'Media' } })),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
