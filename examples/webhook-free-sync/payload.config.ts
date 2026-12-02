/**
 * Keeping video status current without webhooks (e.g. several environments sharing one provider
 * account, or a host the provider can't reach).
 *
 * On a long-running server, `syncPendingTask.cron` is all you need: the plugin registers the
 * `videoSyncPending` jobs task, schedules it and adds a `jobs.autoRun` entry for its queue.
 * On serverless hosts, see `./sync-route.ts` instead.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { videoOptionsFromEnv, videoPlugin } from 'payload-video-streaming'

export default buildConfig({
  admin: { user: 'users' },
  collections: [{ slug: 'users', auth: true, fields: [] }],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./webhook-free.db' } }),
  plugins: [
    videoPlugin(
      videoOptionsFromEnv({
        syncPendingTask: {
          batchSize: 100, // documents refreshed per run
          cron: '*/2 * * * *', // every 2 minutes (or set VIDEO_SYNC_CRON)
          // queue: 'videos',     // default
          // autoRun: false,      // if you already run Payload jobs elsewhere
        },
      }),
    ),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
