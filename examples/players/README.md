# Bring your own player

The plugin doesn't wrap or abstract players. It gives you a **source** with plain URLs, and any player that accepts an HLS or DASH URL works:

```ts
type VideoSource = {
  provider: string // e.g. 'cloudflare'
  assetId: string
  hls: string      // HLS manifest – hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer, AVPlayer
  dash?: string    // DASH manifest, Cloudflare only – Shaka Player, dash.js
  iframe: string   // the provider's own player
  poster: string
  captions: { language: string; label: string }[]
  ready: boolean
  // title, duration, width, height, signed, expiresAt, watch? …
}
```

A player is a component that receives `{ source, options, title }`. `options` holds the player settings editors chose on a video block (`autoplay`, `muted`, `loop`, `controls`, `startTime`, `aspectRatio`, `defaultTextTrack`, `preload`). Pass it as `player` to `Video`, `VideoBlock` or `videoJSXConverters`:

```tsx
import { Video, VideoBlock, videoJSXConverters } from 'payload-video-streaming/react'

<Video video={post.heroVideo} player={MyPlayer} />
<VideoBlock block={block} player={MyPlayer} />
videoJSXConverters({ player: MyPlayer })
```

Leave `player` out to use the provider's iframe player, which needs no JavaScript on your page.

When a video might be resolved in the browser and you render from a Server Component, make your player a Client Component (`'use client'`). That happens with unpopulated relationships, and with private videos the server can't sign (on Cloudflare, without a `signingKey`).

Private videos need no special handling. The signed token sits inside every URL, and tokens are signed to outlast the video (`playback.coverDuration`), so they never expire mid-playback.

## Players

The players below are the ones in [Cloudflare's examples](https://developers.cloudflare.com/stream/examples/); they only need the HLS (or DASH) URL, so they work with any provider. Install each with its own package manager command, and check its docs for current APIs.

### hls.js

See [`HlsJsPlayer.tsx`](./HlsJsPlayer.tsx). It's type-checked with the plugin, and the E2E suite plays it against the fake provider.

### Native `<video>` (Safari, iOS)

```tsx
export const NativePlayer = ({ source, options, title }: VideoPlayerProps) => (
  <video src={source.hls} poster={source.poster} controls autoPlay={options.autoplay} muted={options.muted} playsInline aria-label={title} />
)
```

Chrome and Firefox don't play HLS natively. Use hls.js there.

### Video.js

```tsx
'use client'
import videojs from 'video.js'
import 'video.js/dist/video-js.css'

export const VideoJsPlayer = ({ source, options }: VideoPlayerProps) => {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = document.createElement('video-js')
    ref.current!.append(el)
    const player = videojs(el, {
      autoplay: options.autoplay, controls: options.controls !== false, fluid: true, muted: options.muted, poster: source.poster,
      sources: [{ src: source.hls, type: 'application/x-mpegURL' }],
    })
    return () => player.dispose()
  }, [source.hls])
  return <div ref={ref} />
}
```

### Vidstack

```tsx
'use client'
import { MediaPlayer, MediaProvider } from '@vidstack/react'

export const VidstackPlayer = ({ source, options, title }: VideoPlayerProps) => (
  <MediaPlayer src={source.hls} title={title} poster={source.poster} autoPlay={options.autoplay} muted={options.muted} playsInline>
    <MediaProvider />
  </MediaPlayer>
)
```

Vidstack is now in maintenance mode, and its authors point to Video.js 10.

### Shaka Player (DASH, Cloudflare)

```tsx
'use client'
export const ShakaPlayer = ({ source, options }: VideoPlayerProps) => {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    let player: any
    void import('shaka-player').then(async ({ default: shaka }) => {
      player = new shaka.Player()
      await player.attach(ref.current)
      await player.load(source.dash, options.startTime)
    })
    return () => void player?.destroy()
  }, [source.dash])
  return <video ref={ref} poster={source.poster} controls autoPlay={options.autoplay} muted={options.muted} style={{ width: '100%' }} />
}
```

### dash.js (Cloudflare)

```tsx
'use client'
export const DashJsPlayer = ({ source, options }: VideoPlayerProps) => {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    let player: any
    void import('dashjs').then(({ MediaPlayer }) => {
      player = MediaPlayer().create()
      player.initialize(ref.current, source.dash, Boolean(options.autoplay))
    })
    return () => player?.destroy()
  }, [source.dash])
  return <video ref={ref} poster={source.poster} controls muted={options.muted} style={{ width: '100%' }} />
}
```

### Mobile apps (ExoPlayer, AVPlayer)

Native apps don't need React. Fetch the playback endpoint with the user's session, and pass the HLS URL to the platform player:

```http
GET /api/videos/:id/playback
→ { "provider": "cloudflare", "readyToStream": true, "signed": true, "urls": { "hls": "https://…/manifest/video.m3u8", … }, "expiresAt": "…" }
```

- Android: `MediaItem.fromUri(urls.hls)` with `media3-exoplayer-hls`.
- iOS: `AVPlayer(url: URL(string: urls.hls)!)`.

### Live playback (RTMPS, SRT, WebRTC)

Live playback isn't supported yet. It needs live video support, which is on the [roadmap](../../ROADMAP.md).

## Mux players

Any HLS player above plays Mux videos from `source.hls`. For signed videos the URLs already carry
their tokens, one per audience (`?token=` on the stream, the poster and the animated preview), so
nothing else is needed. Mux also maintains two players of its own.

### Video.js with `@videojs/mux-video`

Mux now recommends Video.js for new web players (`npm install @videojs/react @videojs/mux-video`).
Pass the signed (or public) stream URL as is. The component names follow
[Mux's guide](https://www.mux.com/docs/guides/playback-videojs-with-mux); check the
[Video.js docs](https://videojs.org/docs/framework/react/reference/components/mux-video) for the current props.

```tsx
'use client'
import '@videojs/react/video/skin.css'
import { MuxVideo } from '@videojs/react/media/mux-video'
import { VideoPlayer, VideoSkin } from '@videojs/react/video'

export const MuxVideoJsPlayer = ({ source, options, title }: VideoPlayerProps) => (
  <VideoPlayer>
    <VideoSkin style={{ aspectRatio: '16 / 9', width: '100%' }}>
      <MuxVideo
        autoPlay={options.autoplay}
        crossOrigin="anonymous"
        loop={options.loop}
        muted={options.muted || options.autoplay}
        playsInline
        poster={source.poster}
        src={source.hls}
        title={title}
      />
    </VideoSkin>
  </VideoPlayer>
)
```

### Mux Player (`@mux/mux-player-react`)

Mux Player is in maintenance mode, but existing sites still use it. It takes a playback id and one
token per audience, which you can read back from the source's URLs:

```tsx
'use client'
import MuxPlayer from '@mux/mux-player-react'

/** `https://stream.mux.com/{playbackId}.m3u8?token=…` → playback id and token. */
const muxIds = (source: VideoSource) => {
  const hls = new URL(source.hls)
  const poster = new URL(source.poster)
  const player = new URL(source.iframe)
  return {
    playbackId: hls.pathname.slice(1).replace(/\.m3u8$/, ''),
    tokens: {
      playback: hls.searchParams.get('token') ?? undefined,
      storyboard: player.searchParams.get('storyboard-token') ?? undefined,
      thumbnail: poster.searchParams.get('token') ?? undefined,
    },
  }
}

export const MuxPlayerComponent = ({ source, options, title }: VideoPlayerProps) => {
  const { playbackId, tokens } = muxIds(source)
  return (
    <MuxPlayer
      autoPlay={options.autoplay ? 'muted' : false}
      loop={options.loop}
      metadata={{ video_title: title }}
      muted={options.muted}
      playbackId={playbackId}
      startTime={options.startTime}
      tokens={tokens}
    />
  )
}
```

Or leave `player` out: the plugin then uses Mux's hosted iframe player (`player.mux.com`), with the
tokens and player options already in its URL.

## Bunny Stream players

Any HLS player above plays Bunny videos from `source.hls` (`https://vz-….b-cdn.net/{video}/playlist.m3u8`).
When the library uses CDN token authentication, the token is part of the URL's path, so the
player's requests for renditions and segments carry it too and nothing else is needed. If the
library has **Block direct URL file access** on, the CDN only answers requests with a `Referer`
header: browsers send one from your pages, but `<meta name="referrer" content="no-referrer">` or
`referrerPolicy="no-referrer"` on the player breaks playback.

### Bunny's player

Leave `player` out and the plugin renders Bunny's own player (`player.mediadelivery.net`), with the
block's options (autoplay, muted, loop, start time, captions) in its URL. That needs no JavaScript
on your page.

### Controlling Bunny's player (`player.js`)

Bunny's player implements [player.js](https://github.com/embedly/player.js), so your page can play,
pause, seek and listen to events. [`BunnyPlayer.tsx`](./BunnyPlayer.tsx) renders Bunny's iframe and
hands you a connected player once it's ready (`npm install player.js`). It falls back to the
provider's iframe for other providers. It's type-checked with the plugin, and it was checked against
a real library (`ready`, `play`, `pause`, `timeupdate`, `getCurrentTime`).

```tsx
'use client'
import type { VideoPlayerProps } from 'payload-video-streaming/react'

import { BunnyPlayer } from './BunnyPlayer'

/** Reports progress to your analytics. */
export const TrackedBunnyPlayer = (props: VideoPlayerProps) => (
  <BunnyPlayer
    {...props}
    onReady={(player) => {
      player.on('play', () => track('video_play', props.source.assetId))
      player.on('ended', () => track('video_complete', props.source.assetId))
      player.on('timeupdate', ({ seconds, duration }) => saveProgress(props.source.assetId, seconds / duration))
    }}
  />
)

<Video video={post.heroVideo} player={TrackedBunnyPlayer} />
```
