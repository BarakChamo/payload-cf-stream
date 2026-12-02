/**
 * Videos on Bunny Stream. See docs/providers/bunny.md for the library setup.
 *
 * Env (read by `bunnyOptionsFromEnv`):
 * - BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY, BUNNY_STREAM_CDN_HOSTNAME (required)
 * - BUNNY_STREAM_TOKEN_KEY and/or BUNNY_CDN_TOKEN_KEY, when the library uses token authentication
 * - BUNNY_STREAM_WEBHOOK_SECRET: the library's Read-Only API key, to verify webhooks
 *
 * `videoOptionsFromEnv()` would pick these up too; this example wires the provider explicitly.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { videoField, videoPlugin } from 'payload-video-streaming'
import { bunnyOptionsFromEnv, bunnyStream } from 'payload-video-streaming/bunny'

const bunny = bunnyOptionsFromEnv()
if (!bunny) {
  throw new Error('Set BUNNY_STREAM_LIBRARY_ID, BUNNY_STREAM_API_KEY and BUNNY_STREAM_CDN_HOSTNAME')
}

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        // Read with depth >= 1 for `heroVideo.playback.urls` (HLS, iframe, poster, animated preview, MP4 fallback).
        videoField({ name: 'heroVideo', label: 'Hero video' }),
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./bunny.db' } }),
  plugins: [
    videoPlugin({
      collection: { access: { read: () => true }, adminGroup: 'Media' },
      providers: [
        bunnyStream({
          ...bunny,
          // Bunny's player autoplays unless told not to; the plugin always sends `autoplay` explicitly.
          playback: { iframe: { autoplay: false, preload: true } },
        }),
      ],
      // Webhooks are optional: this keeps processing videos up to date without them.
      syncPendingTask: { cron: '*/5 * * * *' },
    }),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
