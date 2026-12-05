import config from '@payload-config'
/**
 * @description A page for one video, e.g. `app/(frontend)/videos/[id]/page.tsx`: the player, its
 * details, caption languages and a download link, plus Open Graph metadata with the poster image.
 *
 * It reads the video document itself, so the visitor needs read access to the videos collection
 * (e.g. `collection: { access: { read: () => true } }` for a public library). For videos that only
 * appear inside your pages, render them through those pages instead: see ../page.tsx.
 */
import type { Metadata } from 'next'
import { headers } from 'next/headers.js'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { getVideoSource, Video } from 'payload-video-streaming/react'

const loadVideo = async (id: string) => {
	const payload = await getPayload({ config })
	const { user } = await payload.auth({ headers: await headers() })
	return payload
		.findByID({ id, collection: 'videos', depth: 0, overrideAccess: false, user })
		.catch(() => null)
}

/** @description The MP4 download URL in the plugin's `playback` field, when downloads are enabled. */
const downloadUrl = (playback: unknown): string | undefined => {
	if (typeof playback !== 'object' || playback === null || !('urls' in playback)) {
		return undefined
	}
	const { urls } = playback
	return typeof urls === 'object' &&
		urls !== null &&
		'downloadMp4' in urls &&
		typeof urls.downloadMp4 === 'string'
		? urls.downloadMp4
		: undefined
}

export async function generateMetadata({
	params,
}: {
	params: Promise<{ id: string }>
}): Promise<Metadata> {
	const { id } = await params
	const video = await loadVideo(id)
	const source = getVideoSource(video)
	return {
		openGraph: source ? { images: [source.poster], type: 'video.other' } : undefined,
		title: video?.title ?? 'Video',
	}
}

/** @description A string that is present and not empty. */
const isSet = (value: null | string | undefined): value is string =>
	value !== null && value !== undefined && value !== ''

const formatDuration = (seconds?: null | number) =>
	seconds !== undefined && seconds !== null && seconds > 0
		? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`
		: null

export default async function VideoDetailPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params
	const video = await loadVideo(id)
	if (!video) {
		return notFound()
	}
	const download = downloadUrl(video.playback)
	const duration = formatDuration(video.duration)
	const captions = video.captions ?? []

	return (
		<article data-video-page="">
			<h1>{video.title}</h1>
			{/* The populated document goes straight to Video, which reads its `playback` field. */}
			<Video video={video} />
			<dl>
				{duration === null ? null : (
					<>
						<dt>Length</dt>
						<dd>{duration}</dd>
					</>
				)}
				{captions.length > 0 ? (
					<>
						<dt>Captions</dt>
						<dd>{captions.map((c) => (isSet(c.label) ? c.label : c.language)).join(', ')}</dd>
					</>
				) : null}
			</dl>
			{isSet(download) ? <a href={download}>Download MP4</a> : null}
		</article>
	)
}

export const revalidate = 0
