/**
 * @description Using your own player everywhere: pass the same component to `VideoBlock` (layout builders),
 * `videoJSXConverters` (rich text) and `Video` (single video fields). Players are plain
 * components that receive `{ source, options, title }` – see ../../players for hls.js, Video.js,
 * Vidstack, Shaka and dash.js.
 */
import config from '@payload-config'
import { RichText } from '@payloadcms/richtext-lexical/react'
import type { JSXConvertersFunction } from '@payloadcms/richtext-lexical/react'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { videoJSXConverters, Video, VideoBlock } from 'payload-video-streaming/react'

import { HlsJsPlayer } from '../../players/HlsJsPlayer.js'

const converters: JSXConvertersFunction = ({ defaultConverters }) => ({
	...defaultConverters,
	blocks: { ...defaultConverters.blocks, ...videoJSXConverters({ player: HlsJsPlayer }).blocks },
})

interface Page {
	content?: Parameters<typeof RichText>[0]['data']
	heroVideo?: unknown
	layout?: ({ blockType: string; id?: string } & Record<string, unknown>)[]
	title: string
}

export default async function CustomPlayerPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params
	const payload = await getPayload({ config })
	const page = (await payload
		.findByID({ id, collection: 'pages' as never, depth: 1, overrideAccess: false })
		.catch(() => null)) as null | Page
	if (!page) {
		return notFound()
	}

	return (
		<main>
			<h1>{page.title}</h1>
			{page.heroVideo ? <Video player={HlsJsPlayer} video={page.heroVideo} /> : null}
			{page.layout?.map((block, i) =>
				block.blockType === 'video' ? (
					<VideoBlock block={block} key={block.id ?? i} player={HlsJsPlayer} />
				) : null,
			)}
			{page.content ? <RichText converters={converters} data={page.content} /> : null}
		</main>
	)
}
