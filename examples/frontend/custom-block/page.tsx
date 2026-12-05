/**
 * @description A layout builder with your own video block (the hero from ./heroBlockConfig.ts) next
 * to the plugin's `videoBlock()`. Each block type maps to a component; both render with the hls.js
 * player.
 */
import config from '@payload-config'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { VideoBlock } from 'payload-video-streaming/react'

import { HlsJsPlayer } from '../../players/HlsJsPlayer.js'
import { HeroBlock } from './HeroBlock.js'

export default async function CustomBlockPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params
	const payload = await getPayload({ config })
	// Depth 1 populates the videos inside the blocks; overrideAccess: false applies the visitor's access.
	const page = await payload
		.findByID({ id, collection: 'pages', depth: 1, overrideAccess: false })
		.catch(() => null)
	if (!page) {
		return notFound()
	}

	return (
		<main>
			<h1>{page.title}</h1>
			{page.layout?.map((block, i) => {
				switch (block.blockType) {
					case 'hero': {
						return <HeroBlock block={block} key={block.id ?? i} />
					}
					case 'video': {
						return <VideoBlock block={block} key={block.id ?? i} player={HlsJsPlayer} />
					}
					default: {
						// …your other blocks
						return null
					}
				}
			})}
		</main>
	)
}

export const revalidate = 0
