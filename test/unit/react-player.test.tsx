import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { videoJSXConverters } from '../../src/frontend/converters.js'
import { getVideoSource } from '../../src/frontend/source.js'
import { Video, VideoBlock } from '../../src/frontend/Video.js'
import type { VideoPlayerProps } from '../../src/frontend/VideoIframe.js'
import { VideoIframe } from '../../src/frontend/VideoIframe.js'
import type { VideoPlayback } from '../../src/types.js'
import { defined } from '../helpers/defined.js'

const base = 'https://customer-abc.cloudflarestream.com'
const playback = (extra: Partial<VideoPlayback> = {}): VideoPlayback => ({
	assetId: 'uid1',
	provider: 'cloudflare',
	readyToStream: true,
	signed: false,
	signedPlayback: false,
	status: 'ready',
	urls: {
		dash: `${base}/uid1/manifest/video.mpd`,
		hls: `${base}/uid1/manifest/video.m3u8`,
		iframe: `${base}/uid1/iframe`,
		thumbnail: `${base}/uid1/thumbnails/thumbnail.jpg`,
		watch: `${base}/uid1/watch`,
	},
	...extra,
})
const video = { height: 1080, id: 1, playback: playback(), title: 'Launch', width: 1920 }

/** @description A "custom player": anything that takes a source and renders markup. */
function NativePlayer({ options, source, title }: VideoPlayerProps) {
	return (
		<video
			aria-label={title}
			autoPlay={options.autoplay}
			data-player="native"
			muted={options.muted}
			poster={source.poster}
			src={source.hls}
		>
			<track kind="captions" />
		</video>
	)
}

const html = (el: React.ReactElement) => renderToStaticMarkup(el)

describe('VideoIframe', () => {
	it("renders the provider's player with options, a title and the video's aspect ratio", () => {
		const out = html(
			<VideoIframe
				options={{ autoplay: true, startTime: 3 }}
				source={defined(getVideoSource(video))}
				title="Launch"
			/>,
		)
		expect(out).toContain(`src="${base}/uid1/iframe?autoplay=true&amp;muted=true&amp;startTime=3s"`)
		expect(out).toContain('title="Launch"')
		expect(out).toContain('loading="lazy"')
		expect(out).toContain('aspect-ratio:1920 / 1080')
	})
})

describe('Video', () => {
	it('defaults to the iframe player', () => {
		expect(html(<Video video={video} />)).toContain(`${base}/uid1/iframe`)
	})

	it('renders any player component with the source and options', () => {
		const out = html(
			<Video options={{ autoplay: true, muted: true }} player={NativePlayer} video={video} />,
		)
		expect(out).toContain('data-player="native"')
		expect(out).toContain(`src="${base}/uid1/manifest/video.m3u8"`)
		expect(out).toContain(`poster="${base}/uid1/thumbnails/thumbnail.jpg"`)
		expect(out).toContain('aria-label="Launch"')
		expect(out).toContain('autoPlay=""')
	})

	it('shows a placeholder while the video is processing', () => {
		const out = html(<Video video={{ ...video, playback: playback({ readyToStream: false }) }} />)
		expect(out).toContain('This video is still processing')
		expect(out).not.toContain('<iframe')
	})

	it('defers to the browser for unpopulated relationships and unsigned private videos', () => {
		expect(html(<Video video={42} />)).toContain('Loading video…')
		expect(
			html(<Video video={{ id: 3, playback: playback({ signedPlayback: true, urls: null }) }} />),
		).toContain('Loading video…')
		expect(
			html(
				<Video
					video={{
						id: 3,
						playback: playback({ expiresAt: '2000-01-01T00:00:00.000Z', signed: true }),
					}}
				/>,
			),
		).toContain('Loading video…')
	})

	it('renders nothing without a video', () => {
		expect(html(<Video video={null} />)).toBe('')
	})
})

describe('VideoBlock', () => {
	it('applies the block settings and renders the caption', () => {
		const out = html(
			<VideoBlock
				block={{
					aspectRatio: 'square',
					blockType: 'video',
					caption: 'Our launch',
					loop: true,
					video,
				}}
			/>,
		)
		expect(out).toContain('<figure')
		expect(out).toContain('<figcaption>Our launch</figcaption>')
		expect(out).toContain('loop=true')
		expect(out).toContain('aspect-ratio:1 / 1')
		expect(out).toContain('title="Our launch"')
	})

	it('lets callers override block settings and choose the player', () => {
		const out = html(
			<VideoBlock
				block={{ autoplay: false, video }}
				options={{ autoplay: true, muted: true }}
				player={NativePlayer}
			/>,
		)
		expect(out).toContain('data-player="native"')
		expect(out).toContain('autoPlay=""')
		expect(out).not.toContain('<figure')
	})
})

describe('videoJSXConverters', () => {
	it('converts Lexical block nodes with the default or a custom slug', () => {
		const { blocks } = videoJSXConverters()
		expect(Object.keys(blocks)).toStrictEqual(['video'])
		expect(
			html(<>{defined(blocks.video)({ node: { fields: { blockType: 'video', video } } })}</>),
		).toContain('<iframe')

		const custom = videoJSXConverters({ slug: 'clip', player: NativePlayer })
		expect(html(<>{defined(custom.blocks.clip)({ node: { fields: { video } } })}</>)).toContain(
			'data-player="native"',
		)
	})
})

describe('iframe options per provider', () => {
	it('leaves the iframe URL of providers without an option table untouched', () => {
		const source = { ...defined(getVideoSource(video)), provider: 'unknown' }
		expect(
			html(<VideoIframe options={{ autoplay: true, startTime: 3 }} source={source} title="x" />),
		).toContain(`src="${base}/uid1/iframe"`)
	})
})
