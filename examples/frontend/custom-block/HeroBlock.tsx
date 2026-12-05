/**
 * @description Renders the hero block from ./heroBlockConfig.ts: the video plays muted and looping
 * behind the heading, with the hls.js player and no controls. Server Component; only the player
 * runs in the browser.
 *
 * `Video` takes the block's populated `background` field (query the page with `depth >= 1`) and any
 * player component. Logged-out visitors can watch it because the page embeds it (see
 * `playback.embedded`), even when the videos collection itself isn't public.
 */
import { Video } from 'payload-video-streaming/react'

import { HlsJsPlayer } from '../../players/HlsJsPlayer.js'

const isSet = (value: null | string | undefined): value is string =>
	value !== null && value !== undefined && value !== ''

export interface HeroBlockData {
	background?: unknown
	blockType: 'hero'
	cta?: { href?: null | string; label?: null | string }
	heading: string
	id?: null | string
}

export function HeroBlock({ block }: { block: HeroBlockData }) {
	return (
		<section
			data-hero-block=""
			style={{ color: '#fff', display: 'grid', overflow: 'hidden', position: 'relative' }}
		>
			<div aria-hidden style={{ gridArea: '1 / 1', pointerEvents: 'none' }}>
				<Video
					options={{
						aspectRatio: '21 / 9',
						autoplay: true,
						controls: false,
						loop: true,
						muted: true,
					}}
					player={HlsJsPlayer}
					video={block.background}
				/>
			</div>
			<div
				style={{
					alignSelf: 'center',
					gridArea: '1 / 1',
					padding: 32,
					position: 'relative',
					textShadow: '0 1px 8px #000',
				}}
			>
				<h2 style={{ fontSize: 40, margin: 0 }}>{block.heading}</h2>
				{isSet(block.cta?.label) && isSet(block.cta.href) ? (
					<a href={block.cta.href} style={{ color: '#fff' }}>
						{block.cta.label}
					</a>
				) : null}
			</div>
		</section>
	)
}
