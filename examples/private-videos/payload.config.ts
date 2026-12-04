/**
 * Private videos for members only:
 * - every new upload requires signed playback URLs,
 * - tokens are signed locally (no rate-limited Cloudflare API call per view) and expire after 2 hours,
 * - only signed-in members with an active plan get playback tokens,
 * - editors only see and manage the videos they uploaded (owner-scoped access).
 *
 * Create a signing key once with `npx tsx examples/server-scripts/setup-cloudflare.ts` and store
 * the printed values as CLOUDFLARE_STREAM_SIGNING_KEY_ID / CLOUDFLARE_STREAM_SIGNING_KEY_PEM.
 */
import type { Access } from 'payload'

import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { buildConfig } from 'payload'
import { videoPlugin } from 'payload-video-streaming'
import { cloudflareStream } from 'payload-video-streaming/cloudflare'

type Member = { id: number | string; plan?: 'free' | 'pro'; role?: 'admin' | 'editor' | 'member' }

const isStaff = (user: Member | null) => user?.role === 'admin' || user?.role === 'editor'

// Admins see everything; editors only their own uploads (the plugin stores the uploader's id as `creator`).
const ownVideos: Access = ({ req }) => {
  const user = req.user as Member | null
  if (user?.role === 'admin') {
    return true
  }
  return isStaff(user) ? { creator: { equals: String(user!.id) } } : false
}

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    {
      slug: 'users',
      auth: true,
      fields: [
        { name: 'role', type: 'select', defaultValue: 'member', options: ['admin', 'editor', 'member'] },
        { name: 'plan', type: 'select', defaultValue: 'free', options: ['free', 'pro'] },
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./private-videos.db' } }),
  plugins: [
    videoPlugin({
      access: {
        // Who may receive a playback token (checked in addition to collection `read` access).
        playback: ({ req }) => {
          const user = req.user as Member | null
          return isStaff(user) || user?.plan === 'pro'
        },
      },
      collection: {
        override: (collection) => ({
          ...collection,
          access: {
            create: ({ req }) => isStaff(req.user as Member | null),
            delete: ownVideos,
            // Members can read video documents (to get signed playback), staff see their own.
            read: ({ req }) => (isStaff(req.user as Member | null) ? ownVideos({ req } as never) : Boolean(req.user)),
            update: ownVideos,
          },
        }),
      },
      playback: { expiresIn: 2 * 60 * 60 },
      providers: [
        cloudflareStream({
          accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
          apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
          // Optional: restrict where tokens work (max 5 rules), e.g. block a country.
          playback: { accessRules: [{ action: 'block', country: ['XX'], type: 'ip.geoip.country' }] },
          signingKey: {
            keyId: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID!,
            pem: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM,
          },
          // Every video this provider stores is signed (one setting per provider).
          signedPlayback: true,
          upload: { allowedOrigins: ['www.example.com'] },
        }),
      ],
    }),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
