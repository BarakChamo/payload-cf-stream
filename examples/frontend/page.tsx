/**
 * Next.js App Router page (React Server Component) that loads a post and its video through the
 * Local API. Place it at e.g. `app/(frontend)/posts/[id]/page.tsx`.
 *
 * `depth: 1` populates the relationship, and the plugin adds `playback` to the video automatically.
 * Pass `user` + `overrideAccess: false` so access control (and signed-URL rules) apply to the visitor.
 */
import config from '@payload-config'
import { headers } from 'next/headers.js'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'

import { type StreamVideo, VideoPlayer } from './VideoPlayer.js'

type Post = { heroVideo?: null | number | StreamVideo | string; title: string }

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })

  const post = (await payload
    .findByID({ id, collection: 'posts' as never, depth: 1, overrideAccess: false, user })
    .catch(() => null)) as null | Post
  if (!post) {
    return notFound()
  }

  const video = typeof post.heroVideo === 'object' ? post.heroVideo : null
  return (
    <article>
      <h1>{post.title}</h1>
      {video && <VideoPlayer video={video} />}
    </article>
  )
}
