import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { StreamPlayerProps } from '../../src/frontend/StreamIframe.js'
import type { CFStreamPlayback } from '../../src/types.js'

import { cfStreamJSXConverters } from '../../src/frontend/converters.js'
import { StreamIframe } from '../../src/frontend/StreamIframe.js'
import { StreamVideo, VideoBlock } from '../../src/frontend/StreamVideo.js'
import { getStreamSource } from '../../src/frontend/source.js'

const base = 'https://customer-abc.cloudflarestream.com'
const playback = (extra: Partial<CFStreamPlayback> = {}): CFStreamPlayback => ({
  readyToStream: true,
  requiresSignedURLs: false,
  signed: false,
  status: 'ready',
  uid: 'uid1',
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

/** A "custom player": anything that takes a source and renders markup. */
const NativePlayer = ({ options, source, title }: StreamPlayerProps) => (
  <video aria-label={title} autoPlay={options.autoplay} data-player="native" muted={options.muted} poster={source.poster} src={source.hls} />
)

const html = (el: React.ReactElement) => renderToStaticMarkup(el)

describe('StreamIframe', () => {
  it("renders Cloudflare's player with options, a title and the video's aspect ratio", () => {
    const out = html(<StreamIframe options={{ autoplay: true, startTime: 3 }} source={getStreamSource(video)!} title="Launch" />)
    expect(out).toContain(`src="${base}/uid1/iframe?autoplay=true&amp;muted=true&amp;startTime=3s"`)
    expect(out).toContain('title="Launch"')
    expect(out).toContain('loading="lazy"')
    expect(out).toContain('aspect-ratio:1920 / 1080')
  })
})

describe('StreamVideo', () => {
  it('defaults to the iframe player', () => {
    expect(html(<StreamVideo video={video} />)).toContain(`${base}/uid1/iframe`)
  })

  it('renders any player component with the source and options', () => {
    const out = html(<StreamVideo options={{ autoplay: true, muted: true }} player={NativePlayer} video={video} />)
    expect(out).toContain('data-player="native"')
    expect(out).toContain(`src="${base}/uid1/manifest/video.m3u8"`)
    expect(out).toContain(`poster="${base}/uid1/thumbnails/thumbnail.jpg"`)
    expect(out).toContain('aria-label="Launch"')
    expect(out).toContain('autoPlay=""')
  })

  it('shows a placeholder while the video is processing', () => {
    const out = html(<StreamVideo video={{ ...video, playback: playback({ readyToStream: false }) }} />)
    expect(out).toContain('This video is still processing')
    expect(out).not.toContain('<iframe')
  })

  it('defers to the browser for unpopulated relationships and unsigned private videos', () => {
    expect(html(<StreamVideo video={42} />)).toContain('Loading video…')
    expect(html(<StreamVideo video={{ id: 3, playback: playback({ requiresSignedURLs: true, urls: null }) }} />)).toContain('Loading video…')
    expect(html(<StreamVideo video={{ id: 3, playback: playback({ expiresAt: '2000-01-01T00:00:00.000Z', signed: true }) }} />)).toContain(
      'Loading video…',
    )
  })

  it('renders nothing without a video', () => {
    expect(html(<StreamVideo video={null} />)).toBe('')
  })
})

describe('VideoBlock', () => {
  it('applies the block settings and renders the caption', () => {
    const out = html(<VideoBlock block={{ aspectRatio: 'square', blockType: 'cfStreamVideo', caption: 'Our launch', loop: true, video }} />)
    expect(out).toContain('<figure')
    expect(out).toContain('<figcaption>Our launch</figcaption>')
    expect(out).toContain('loop=true')
    expect(out).toContain('aspect-ratio:1 / 1')
    expect(out).toContain('title="Our launch"')
  })

  it('lets callers override block settings and choose the player', () => {
    const out = html(<VideoBlock block={{ autoplay: false, video }} options={{ autoplay: true, muted: true }} player={NativePlayer} />)
    expect(out).toContain('data-player="native"')
    expect(out).toContain('autoPlay=""')
    expect(out).not.toContain('<figure')
  })
})

describe('cfStreamJSXConverters', () => {
  it('converts Lexical block nodes with the default or a custom slug', () => {
    const { blocks } = cfStreamJSXConverters()
    expect(Object.keys(blocks)).toEqual(['cfStreamVideo'])
    expect(html(<>{blocks.cfStreamVideo!({ node: { fields: { blockType: 'cfStreamVideo', video } } })}</>)).toContain('<iframe')

    const custom = cfStreamJSXConverters({ slug: 'clip', player: NativePlayer })
    expect(html(<>{custom.blocks.clip!({ node: { fields: { video } } })}</>)).toContain('data-player="native"')
  })
})
