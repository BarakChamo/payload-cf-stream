/**
 * Minimal setup: a videos collection backed by Cloudflare Stream, referenced from a `posts` collection.
 *
 * Env: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_STREAM_API_TOKEN (Account → Stream → Edit), PAYLOAD_SECRET.
 * `videoOptionsFromEnv()` configures every provider whose variables are set.
 * Any database adapter works; SQLite keeps the example self-contained.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { videoOptionsFromEnv, videoPlugin, videoField } from 'payload-video-streaming'

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        // A relationship to the plugin's `videos` collection. Read with depth >= 1 to get
        // `heroVideo.playback.urls` (HLS, iframe, thumbnail, and DASH on Cloudflare…).
        videoField({ name: 'heroVideo', label: 'Hero video' }),
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./basic.db' } }),
  plugins: [
    // Reads CLOUDFLARE_* (and VIDEO_*) variables; anything passed here wins.
    videoPlugin(videoOptionsFromEnv({ collection: { adminGroup: 'Media' } })),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
