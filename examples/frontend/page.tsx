/**
 * Next.js App Router page (React Server Component) that renders a page's hero video – a
 * `cfStreamVideoField({ name: 'heroVideo' })` relationship. Place it at e.g. `app/(frontend)/[id]/page.tsx`.
 *
 * - `depth: 1` populates the relationship, and the plugin adds playback URLs to the video.
 * - `user` + `overrideAccess: false` apply access control (and `access.playback`) to the visitor.
 * - `StreamVideo` renders Cloudflare's player with no client-side JavaScript. Unpopulated videos, and
 *   private videos the server couldn't sign, are fetched in the browser automatically.
 */
import config from '@payload-config'
import { headers } from 'next/headers.js'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { StreamVideo } from 'payload-cf-stream/react'

export default async function VideoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })

  const page = (await payload
    .findByID({ id, collection: 'pages' as never, depth: 1, overrideAccess: false, user })
    .catch(() => null)) as null | { heroVideo?: unknown; title: string }
  if (!page) {
    return notFound()
  }

  return (
    <article>
      <h1>{page.title}</h1>
      <StreamVideo video={page.heroVideo} />
    </article>
  )
}

/**
 * Signed URLs expire. With a `signingKey`, the server signs each video for at least its duration
 * (`playback.coverDuration`), so don't cache this page longer than `playback.expiresIn`:
 */
export const revalidate = 0
