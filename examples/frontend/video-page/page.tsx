/**
 * A page for one video, e.g. `app/(frontend)/videos/[id]/page.tsx`: the player, its details, caption
 * languages and a download link, plus Open Graph metadata with the poster image.
 *
 * It reads the video document itself, so the visitor needs read access to the videos collection
 * (e.g. `collection: { access: { read: () => true } }` for a public library). For videos that only
 * appear inside your pages, render them through those pages instead: see ../page.tsx.
 */
import type { Metadata } from 'next'

import config from '@payload-config'
import { headers } from 'next/headers.js'
import { notFound } from 'next/navigation.js'
import { getPayload, type PayloadRequest } from 'payload'
import { getVideoSource, Video } from 'payload-video-streaming/react'

type VideoDoc = {
  captions?: { label?: string; language: string }[]
  duration?: number
  id: number | string
  playback?: { urls?: { downloadMp4?: string } | null } | null
  title?: string
}

const loadVideo = async (id: string): Promise<null | VideoDoc> => {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })
  return (await payload
    .findByID({ id, collection: 'videos' as never, depth: 0, overrideAccess: false, user: user as PayloadRequest['user'] })
    .catch(() => null)) as null | VideoDoc
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const video = await loadVideo((await params).id)
  const source = getVideoSource(video)
  return {
    openGraph: source ? { images: [source.poster], type: 'video.other' } : undefined,
    title: video?.title ?? 'Video',
  }
}

const formatDuration = (seconds?: number) =>
  seconds ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}` : null

export default async function VideoDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const video = await loadVideo((await params).id)
  if (!video) {
    return notFound()
  }
  const download = video.playback?.urls?.downloadMp4

  return (
    <article data-video-page="">
      <h1>{video.title}</h1>
      {/* The populated document goes straight to Video, which reads its `playback` field. */}
      <Video video={video} />
      <dl>
        {formatDuration(video.duration) ? (
          <>
            <dt>Length</dt>
            <dd>{formatDuration(video.duration)}</dd>
          </>
        ) : null}
        {video.captions?.length ? (
          <>
            <dt>Captions</dt>
            <dd>{video.captions.map((c) => c.label || c.language).join(', ')}</dd>
          </>
        ) : null}
      </dl>
      {download ? <a href={download}>Download MP4</a> : null}
    </article>
  )
}

export const revalidate = 0
