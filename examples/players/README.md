# Bring your own player

The plugin doesn't wrap or abstract players. It gives you a **source** with plain URLs, and any player that accepts an HLS or DASH URL works:

```ts
type StreamSource = {
  hls: string      // …/manifest/video.m3u8 – hls.js, Video.js, Vidstack, native Safari/iOS, ExoPlayer, AVPlayer
  dash: string     // …/manifest/video.mpd  – Shaka Player, dash.js
  iframe: string   // Cloudflare's own player
  poster: string
  captions: { language: string; label: string }[]
  ready: boolean
  // title, duration, width, height, signed, expiresAt …
}
```

A player is a component that receives `{ source, options, title }`. `options` holds the player settings editors chose on a video block (`autoplay`, `muted`, `loop`, `controls`, `startTime`, `aspectRatio`, `defaultTextTrack`, `preload`). Pass it as `player` to `StreamVideo`, `VideoBlock` or `cfStreamJSXConverters`:

```tsx
import { StreamVideo, VideoBlock, cfStreamJSXConverters } from 'payload-cf-stream/react'

<StreamVideo video={post.heroVideo} player={MyPlayer} />
<VideoBlock block={block} player={MyPlayer} />
cfStreamJSXConverters({ player: MyPlayer })
```

Leave `player` out to use Cloudflare's iframe player, which needs no JavaScript on your page.

When a video might be resolved in the browser and you render from a Server Component, make your player a Client Component (`'use client'`). That happens with unpopulated relationships, and with private videos when you have no `signingKey`.

Private videos need no special handling. The signed token sits inside every URL, and tokens are signed to outlast the video (`playback.coverDuration`), so they never expire mid-playback.

## Players

The players below are the ones in [Cloudflare's examples](https://developers.cloudflare.com/stream/examples/). Install each with its own package manager command, and check its docs for current APIs.

### hls.js

See [`HlsJsPlayer.tsx`](./HlsJsPlayer.tsx). It's type-checked with the plugin, and the E2E suite plays it against the fake Stream server.

### Native `<video>` (Safari, iOS)

```tsx
export const NativePlayer = ({ source, options, title }: StreamPlayerProps) => (
  <video src={source.hls} poster={source.poster} controls autoPlay={options.autoplay} muted={options.muted} playsInline aria-label={title} />
)
```

Chrome and Firefox don't play HLS natively. Use hls.js there.

### Video.js

```tsx
'use client'
import videojs from 'video.js'
import 'video.js/dist/video-js.css'

export const VideoJsPlayer = ({ source, options }: StreamPlayerProps) => {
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

export const VidstackPlayer = ({ source, options, title }: StreamPlayerProps) => (
  <MediaPlayer src={source.hls} title={title} poster={source.poster} autoPlay={options.autoplay} muted={options.muted} playsInline>
    <MediaProvider />
  </MediaPlayer>
)
```

Vidstack is now in maintenance mode, and its authors point to Video.js 10.

### Shaka Player (DASH)

```tsx
'use client'
export const ShakaPlayer = ({ source, options }: StreamPlayerProps) => {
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

### dash.js

```tsx
'use client'
export const DashJsPlayer = ({ source, options }: StreamPlayerProps) => {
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
GET /api/cf-stream-videos/:id/playback
→ { "readyToStream": true, "signed": true, "urls": { "hls": "https://…/manifest/video.m3u8", … }, "expiresAt": "…" }
```

- Android: `MediaItem.fromUri(urls.hls)` with `media3-exoplayer-hls`.
- iOS: `AVPlayer(url: URL(string: urls.hls)!)`.

### Live playback (RTMPS, SRT, WebRTC)

Live playback isn't supported yet. It needs Stream Live support, which is on the [roadmap](../../ROADMAP.md).
