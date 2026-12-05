# Rendering videos on your site

`payload-video-streaming/react` renders videos from every provider in any React app, in Server and Client Components. It doesn't import Payload or Next.js.

Every example below is in [`examples/frontend`](../examples/frontend). Each one is type-checked in CI and served by the dev app under `/examples/…`, where the E2E suite loads it as a logged-out visitor.

## Pick the right piece

| You have… | Use | Example |
| --- | --- | --- |
| A video field on a page or post (`videoField()`) | `<Video video={doc.heroVideo} />` | [page.tsx](../examples/frontend/page.tsx) |
| The plugin's video block in a layout builder | `<VideoBlock block={block} />` | [layout-blocks](../examples/frontend/layout-blocks/page.tsx) |
| Video blocks inside Lexical rich text | `videoJSXConverters()` | [rich-text](../examples/frontend/rich-text/page.tsx) |
| **Your own block** that contains a video (a hero, a card, a testimonial…) | `<Video video={block.background} player={…} options={…} />` inside your block component | [custom-block](../examples/frontend/custom-block/) |
| **A page per video** (`/videos/[id]`) | Read the video document, then `<Video video={doc} />` | [video-page](../examples/frontend/video-page/page.tsx) |
| A client-only app (SPA, widget, another site) | `useVideoSource(id, { apiBase })`, then any player | [client-side](../examples/frontend/client-side/ClientOnlyVideo.tsx) |
| Your own player everywhere | Pass `player` to all of the above | [custom-player](../examples/frontend/custom-player/page.tsx), [players](../examples/players) |

## Query with `depth >= 1`

Populate video relationships when you read the page, and apply the visitor's access:

```ts
const page = await payload.findByID({ collection: 'pages', id, depth: 1, overrideAccess: false, user })
```

- **Populated videos** carry a virtual `playback` field with their URLs. `Video` renders them on the server, with no client-side fetching.
- **An unpopulated id** (`depth: 0`) makes `Video` fetch the video in the browser through `GET /api/videos/:id/playback`. That needs read access to the video document, so prefer populating.
- **Lexical** populates videos inside rich-text blocks within the editor's `maxDepth`, so `depth: 1` is enough.

## Who can watch

**Embedded videos play for anyone who can read the page.** With the default `playback.embedded: true`, a visitor who can read a page (or post, or any document) can watch the videos it embeds, even when the videos collection itself isn't readable by them. This covers:

- video fields;
- video blocks;
- your own blocks containing a `videoField()`;
- rich text.

**Some videos stay hidden even when embedded:**

- videos with signed playback (`signedPlayback`);
- with `moderation` on, videos not approved yet;
- videos `access.playback` denies: these come back without playback URLs.

The video documents themselves stay as private as your collection access says. Visitors can't list them, read them by id, or call the playback endpoint, unless your access allows it. `playback.embedded: false` turns embedding off, so playback then follows the videos collection's read access only.

**Visitors get only what a player needs.** A video read only because it's embedded comes with `id`, `title`, `provider`, `assetId`, `playbackId`, `status`, `readyToStream`, `signedPlayback`, `progress`, `duration`, `width`, `height`, `thumbnailTime`, `poster`, `captions`, `error`, `playback`, `createdAt` and `updatedAt` (exported as `EMBEDDED_VIDEO_FIELDS`). Internal fields such as the owner, `meta`, `creator` and the provider's raw data are left out. Readers with access to the videos collection get the whole document. To give visitors fields you added with `collection.override`, list them in `playback.embeddedFields`:

```ts
videoPlugin({
  playback: { embeddedFields: ['description', 'credits'] },
  // …
})
```

**Signed videos** play only with a token. Visitors get one when they can read the video and `access.playback` allows it. See [Signed (private) videos](#signed-private-videos).

## Signed (private) videos

Signed playback is optional, off by default, and **one setting per provider**: every video a provider stores is signed, or none is.

- **Turning it on:** set it with the provider's `signedPlayback` option, or for every provider with the plugin's `upload.signedPlayback`.
- **In the admin:** editors see the setting but can't change it for a single video.

```ts
cloudflareStream({ accountId, apiToken, signedPlayback: true, signingKey })
muxVideo({ tokenId, tokenSecret, signedPlayback: true, signingKey })
bunnyStream({ libraryId, apiKey, cdnHostname, signedPlayback: true, embedTokenKey, cdnTokenKey })
```

| Provider | Environment variable | Needs |
| --- | --- | --- |
| Cloudflare Stream | `CLOUDFLARE_STREAM_SIGNED_PLAYBACK` | Nothing more. A `signingKey` is optional: without one, the playback endpoint asks Cloudflare's rate-limited `/token` API |
| Mux | `MUX_SIGNED_PLAYBACK` | A `signingKey`: Mux has no token API (startup fails without one) |
| Bunny Stream | `BUNNY_STREAM_SIGNED_PLAYBACK` | The library's token authentication turned on in Bunny, and its token keys. On by default when a token key is set |

**Public and signed videos side by side:** configure the provider twice, with different `id`s and one of them signed. Editors then choose the provider when they upload.

**Changing the setting:**

- New videos follow the new setting.
- Existing videos update when they next sync. To update them all at once, run `getVideo(payload).applySigning()`.
- On Mux, switching replaces a video's playback ID, so old URLs stop working.

When a provider signs its videos:

- **With a signing key**, every read includes freshly signed URLs, for readers that pass `access.playback`. That means `signingKey` on Cloudflare and Mux, and the token keys on Bunny.
- **Without one**, reads return `urls: null`. `Video` then calls the playback endpoint, which can only sign through Cloudflare's rate-limited `/token` API. Mux and Bunny have no such API, so configure their keys.

```ts
const res = await fetch(`/api/videos/${id}/playback?expiresIn=600`, { credentials: 'include' })
const { urls, expiresAt } = await res.json()
```

**Token lifetime:**

- Tokens are signed to outlast the video, so they never expire mid-playback.
- By default a token lasts `max(playback.expiresIn, duration × 2 + 10 minutes)`, capped at the provider's maximum.

**How it differs by provider:**

- **Mux:** switching a video between public and signed replaces its playback ID, so old public URLs stop working.
- **Downloads of signed videos:** the token must allow them. That happens automatically once an MP4 download is ready, or pass `?downloadable=true`.

## Players

By default `Video`, `VideoBlock` and the rich-text converter render the provider's iframe player, which adds no JavaScript to your page.

A player is any component that receives `{ source, options, title }`:

- `source` holds plain URLs: `hls`, `iframe`, `poster`, plus `dash` and `watch` where the provider has them.
- `options` are the player settings, such as `autoplay`, `muted`, `loop`, `controls`, `startTime` and `aspectRatio`. Video blocks store them per block, and you can pass your own.

```tsx
<Video video={page.heroVideo} player={HlsJsPlayer} options={{ muted: true, autoplay: true, loop: true }} />
```

Players that use browser APIs (hls.js, Video.js…) must be Client Components (`'use client'`). The page around them can stay a Server Component.

For Mux viewing stats from your own player, start `mux-embed` with `monitorMuxData` ([Mux guide](./providers/mux.md#your-own-player-with-mux-data)).

Ready-made players and snippets: [examples/players](../examples/players), covering hls.js, native `<video>`, Video.js, Vidstack, Shaka, dash.js, Mux Player, Bunny's player controlled with player.js, and mobile apps.

## Posters

Editors choose each video's poster in the admin, in the **Poster** section of the video:

| Mode | What it is | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- | --- |
| **Frame** | A still frame | Any frame: scrub the video, then "Use this frame" | Any frame | One of Bunny's 5 generated thumbnails |
| **Animated clip** | A looping clip as the poster | GIF of the chosen start and length (up to 10 s) | Animated WebP of the chosen start and length | Bunny's own animated preview (fixed range) |
| **Image** | An image from your media | ✓ | ✓ | ✓ (Bunny fetches it, so it must be public) |

Image posters need an upload collection to pick from: `videoPlugin({ poster: { imageCollection: 'media' } })`.

The chosen poster is in every playback result:

- `playback.urls.poster` is the poster as chosen: a still frame, an animated clip or the image.
- `playback.urls.thumbnail` is always a still frame, for lists and social cards.
- `playback.urls.animated` is the clip, when there is one.

In React, `source.poster` and `source.thumbnail` mirror them. The default players use the chosen poster too:

- Cloudflare's player and Mux Player receive it as their `poster`.
- On Bunny, the choice is saved at Bunny, so its player shows it.
- Your own player uses `source.poster`, as `<video poster>` or your player's poster option:

```tsx
const MyPlayer = ({ source }: VideoPlayerProps) => <video src={source.hls} poster={source.poster} controls />
```

Animated posters are images: browsers play GIF and WebP posters in `<video poster>` and `<img>`. GIFs are heavy, so Cloudflare clips are kept small (270p, 8 frames per second).

## Seek previews (storyboards)

Seek previews are the thumbnails a player shows while you hover or drag its timeline. The plugin publishes them in the format most players read, a **WebVTT thumbnails track**, at `playback.urls.storyboard` (`source.storyboard` in React):

| Provider | Storyboard |
| --- | --- |
| Mux | Mux's own (sprite tiles), signed for private videos |
| Cloudflare Stream | Generated by the plugin: one cue every 2 seconds or more, pointing at Cloudflare's frame thumbnails. Served at a signed URL, no session needed |
| Bunny Stream | Generated by the plugin over Bunny's seek sprites (sheets of 6×6 tiles, one frame every 2 seconds, every second under 10 seconds). Served at a signed URL, no session needed; the tiles are signed like the video's other files |

Pass it to your player:

```tsx
// Vidstack
<MediaPlayer src={source.hls}><DefaultVideoLayout thumbnails={source.storyboard} icons={defaultLayoutIcons} /></MediaPlayer>
// Plyr
new Plyr(video, { previewThumbnails: { enabled: Boolean(source.storyboard), src: source.storyboard } })
// Video.js: with a thumbnails plugin such as videojs-vtt-thumbnails
player.vttThumbnails({ src: source.storyboard })
```

Players without built-in support can use the helpers in `payload-video-streaming/react`:

- `useStoryboard(source.storyboard)` loads the track and returns `frameAt(seconds)`: the image URL, plus the tile for sprites.
- `parseStoryboardVtt` and `storyboardCueAt` do the same without React.

[`examples/players/StoryboardSeekBar.tsx`](../examples/players/StoryboardSeekBar.tsx) adds a seek bar with hover previews to the hls.js player.

## Your own blocks

Any block can hold a `videoField()`:

```ts
// payload config
const heroBlock: Block = {
  slug: 'hero',
  fields: [
    { name: 'heading', type: 'text' },
    videoField({ name: 'background' }), // editors can pick a video or upload one right there
  ],
}
```

```tsx
// renderer
export const HeroBlock = ({ block }) => (
  <section>
    <Video video={block.background} player={HlsJsPlayer} options={{ autoplay: true, muted: true, loop: true, controls: false }} />
    <h2>{block.heading}</h2>
  </section>
)
```

The full version, with a call to action and the page that renders it next to the plugin's `videoBlock()`, is in [examples/frontend/custom-block](../examples/frontend/custom-block/).

## Caching

Public (unsigned) video URLs don't expire, so pages that embed them can be cached like any other page.

Signed URLs expire. Don't cache pages that embed signed videos for longer than `playback.expiresIn`, or render those players in the browser. `useVideoSource` refreshes tokens before they expire.
