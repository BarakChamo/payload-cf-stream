/**
 * Videos on Mux, referenced from a `posts` collection.
 *
 * Env (Mux's own names):
 * - MUX_TOKEN_ID, MUX_TOKEN_SECRET: an access token with Mux Video read + write
 * - MUX_SIGNING_KEY_ID, MUX_SIGNING_KEY_PRIVATE: only for private (signed) videos;
 *   create them with examples/server-scripts/setup-mux.ts
 * - MUX_WEBHOOK_SECRET: optional, the signing secret of the webhook pointing at /api/videos/webhook/mux
 *
 * Mux fetches caption files from your server, so `serverURL` must be reachable from the internet
 * when editors upload captions.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { videoField, videoPlugin } from 'payload-video-streaming'
import { muxVideo } from 'payload-video-streaming/mux'

const signingKey =
  process.env.MUX_SIGNING_KEY_ID && process.env.MUX_SIGNING_KEY_PRIVATE
    ? { keyId: process.env.MUX_SIGNING_KEY_ID, privateKey: process.env.MUX_SIGNING_KEY_PRIVATE }
    : undefined

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        // Read with depth >= 1 to get `heroVideo.playback.urls` (HLS, iframe, poster, animated preview…).
        videoField({ name: 'heroVideo', label: 'Hero video' }),
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./mux.db' } }),
  plugins: [
    videoPlugin({
      collection: { adminGroup: 'Media' },
      providers: [
        muxVideo({
          signingKey,
          tokenId: process.env.MUX_TOKEN_ID!,
          tokenSecret: process.env.MUX_TOKEN_SECRET!,
          upload: { videoQuality: 'basic' },
          webhook: { secret: process.env.MUX_WEBHOOK_SECRET },
        }),
      ],
      // Without a webhook, a jobs task moves videos from "processing" to "ready".
      syncPendingTask: { cron: '* * * * *' },
    }),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
  serverURL: process.env.SERVER_URL || 'http://localhost:3000',
})
