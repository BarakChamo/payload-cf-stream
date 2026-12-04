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

**Signed videos** play only with a token. Visitors get one when they can read the video and `access.playback` allows it. See [Signed (private) videos](#signed-private-videos).

## Signed (private) videos

Turn on `signedPlayback` for a video (or `upload.signedPlayback` for every new one). Then:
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
- **Bunny:** signing is a library setting, so the admin shows `signedPlayback` read-only.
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

Ready-made players and snippets: [examples/players](../examples/players), covering hls.js, native `<video>`, Video.js, Vidstack, Shaka, dash.js, Mux Player, Bunny's player controlled with player.js, and mobile apps.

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
