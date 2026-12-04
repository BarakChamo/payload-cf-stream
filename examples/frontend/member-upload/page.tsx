/**
 * Members upload their own videos from your site. The page signs a member in (the `members` auth
 * collection), shows an upload form, and lists the member's videos with their processing and review
 * state. Rules live in the plugin options (see dev/payload.config.ts):
 *
 * - `ownership: { relationTo: 'members' }` records who uploaded each video.
 * - `moderation: true` holds member uploads as `pending` until an admin approves them.
 * - `collection.access` uses `approvedOrOwner()` and `ownerOr()`: everyone sees approved videos,
 *   members also see and edit their own.
 * - `upload.maxFileSize`, `upload.allowedTypes` and `upload.validate` (a quota) refuse uploads
 *   before anything reaches the provider.
 */
import config from '@payload-config'
import { headers } from 'next/headers.js'
import { getPayload } from 'payload'

import { MemberLogin, MemberUploadForm } from './MemberUpload.js'

const REVIEW: Record<string, string> = { approved: 'Published', pending: 'Waiting for review', rejected: 'Rejected' }

export default async function MemberUploadPage() {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })
  const member = user?.collection === 'members' ? user : null

  if (!member) {
    return (
      <article>
        <h1>Upload a video</h1>
        <p>Sign in to upload videos.</p>
        <MemberLogin />
      </article>
    )
  }

  const { docs } = await payload.find({
    collection: 'videos' as never,
    depth: 0,
    overrideAccess: false,
    sort: '-createdAt',
    user: member,
    where: { owner: { equals: member.id } },
  })
  const videos = docs as unknown as { id: number | string; moderation?: string; status?: string; title?: string }[]

  return (
    <article>
      <h1>Upload a video</h1>
      <p>Signed in as {String(member.email)}.</p>
      <MemberUploadForm />
      <h2>Your videos</h2>
      {videos.length === 0 ? (
        <p>No videos yet.</p>
      ) : (
        <ul data-testid="member-videos">
          {videos.map((video) => (
            <li data-moderation={video.moderation} data-status={video.status} key={video.id}>
              {video.title} · {video.status} · {REVIEW[video.moderation ?? ''] ?? video.moderation}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

export const revalidate = 0
