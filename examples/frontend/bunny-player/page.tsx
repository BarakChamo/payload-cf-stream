/**
 * A page's hero video in Bunny Stream's own player, controlled from the page with player.js
 * (`npm install player.js`). The plugin renders Bunny's player by default; pass a player component
 * only when the page needs to drive it or react to it, as here.
 *
 * Videos from other providers fall back to their own iframe player.
 */
import config from '@payload-config'
import { headers } from 'next/headers.js'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { Video } from 'payload-video-streaming/react'

import { ControlledBunnyPlayer } from './ControlledBunnyPlayer.js'

export default async function BunnyPlayerPage({ params }: { params: Promise<{ id: string }> }) {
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
      <Video player={ControlledBunnyPlayer} video={page.heroVideo} />
    </article>
  )
}

export const revalidate = 0
