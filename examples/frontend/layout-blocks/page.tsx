/**
 * @description Renders a layout builder (a `blocks` field) that includes video blocks. Server Component; the
 * video blocks need no client-side JavaScript with the provider's player.
 */
import config from '@payload-config'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { VideoBlock } from 'payload-video-streaming/react'

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params
	const payload = await getPayload({ config })
	const page = await payload
		.findByID({ id, collection: 'pages', depth: 1, overrideAccess: false })
		.catch(() => null)
	if (!page) {
		return notFound()
	}

	return (
		<main>
			<h1>{page.title}</h1>
			{page.layout?.map((block, i) =>
				// Applies the editor's settings (autoplay, loop, start time, aspect ratio…) and caption.
				// Render your other block types here.
				block.blockType === 'video' ? <VideoBlock block={block} key={block.id ?? i} /> : null,
			)}
		</main>
	)
}
