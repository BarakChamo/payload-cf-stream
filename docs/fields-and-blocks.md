# Video fields and blocks

How videos fit into your content model: a relationship field for your own collections, a block for layout builders and rich text, and what a video document holds.

To render them on your site, see [Rendering videos](./rendering.md).

## `videoField()`

A relationship to the videos collection, for any collection, group, array or block:

```ts
import { videoField } from 'payload-video-streaming'

{ slug: 'posts', fields: [{ name: 'title', type: 'text' }, videoField({ name: 'heroVideo' })] }
```

- **Options:** it takes the usual relationship options (`label`, `required`, `admin`, …) plus `hasMany` and `collectionSlug`. Set `collectionSlug` if you changed the plugin's.
- **Uploading:** in the admin, it shows Payload's picker plus **"Upload new video"**. Editors can upload without leaving the document, and the new video is selected when the upload finishes. `upload: false` shows only the picker.
- **Watching:** visitors who can read the document can watch the videos it embeds, unless they're restricted (see [Who can watch](./rendering.md#who-can-watch)).

## The video document

Read a video field with `depth >= 1`, and the video carries a virtual `playback` field with its URLs, in every REST, GraphQL and Local API read:

```jsonc
{
  "heroVideo": {
    "id": 1,
    "title": "Launch trailer",
    "provider": "cloudflare",
    "status": "ready",
    "duration": 42.5,
    "playback": {
      "readyToStream": true,
      "signed": false,
      "urls": {
        "hls": "https://customer-xxxx.cloudflarestream.com/ea95…/manifest/video.m3u8",
        "iframe": "https://customer-xxxx.cloudflarestream.com/ea95…/iframe",
        "thumbnail": "https://customer-xxxx.cloudflarestream.com/ea95…/thumbnails/thumbnail.jpg"
        // poster (the editor's choice), storyboard (seek previews), dash and watch (Cloudflare),
        // animated, downloadMp4 when available
      }
    }
  }
}
```

Fields of a video document:

| Group | Fields |
| --- | --- |
| Identity | `title`, `provider`, `assetId`, `playbackId`, `uploadId` (`provider` + `assetId` is unique) |
| Processing | `status`, `progress`, `readyToStream`, `error { code, message }` |
| Media | `duration`, `width`, `height`, `size` |
| Playback | `signedPlayback` (read-only: the provider's setting), `allowedOrigins`, `captions`, `audioTracks` ([Audio tracks](./audio-tracks.md)), `downloads` |
| Poster | `poster.mode` (`frame`, `animated`, `image`), `thumbnailTime` (frame, seconds), `poster.choice` (Bunny's generated thumbnail, 1–5), `poster.clipStart` / `poster.clipDuration` (animated), `poster.image` / `poster.imageUrl` (image). See [Posters](./rendering.md#posters) |
| Member uploads | `owner` (with `ownership`), `moderation` (with `moderation`) |
| Bookkeeping | `meta`, `creator`, `uploadedAt`, `readyAt`, `lastSyncedAt`, `replacedAssetId`, `providerData` (hidden raw payload) |

Statuses are the same on every provider: `waiting`, `queued`, `processing` (with `progress` when the provider reports it), `ready` and `error`. The [API reference](./api.md#statuses) maps them to each provider's states.

## `videoBlock()`

An ordinary Payload block for layout builders and Lexical rich text. It holds a video, an optional caption and the player settings an editor chooses: autoplay, muted, loop, controls, start time, aspect ratio and default captions. In the admin, each block row shows the video's thumbnail and title.

```ts
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { videoBlock, videoBlockReferences } from 'payload-video-streaming'

fields: [
  // Inline, in any blocks field:
  { name: 'layout', type: 'blocks', blocks: [videoBlock(), /* your blocks */] },

  // Or register it once with `videoPlugin({ videoBlock: true })` and reference it by slug.
  // `videoBlockReferences` returns the right shape for Payload 3 (`blockReferences`) and 4 (`blocks`).
  { name: 'sections', type: 'blocks', ...videoBlockReferences('video') },

  // Lexical takes the slug on both versions (with `videoBlock: true`), or the block itself:
  {
    name: 'content',
    type: 'richText',
    editor: lexicalEditor({
      features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['video'] })],
    }),
  },
]
```

`videoBlock({ slug, defaults, fields, interfaceName, collectionSlug })` changes:

- the slug (default `video`);
- the editor's default settings;
- the fields;
- the TypeScript interface name (default `VideoBlock`).

See [`examples/video-blocks`](../examples/video-blocks/payload.config.ts).

## Your own blocks

Any block can contain a `videoField()`, for example a hero section with a background video. Render it with `Video` and any player. See [Rendering videos → Your own blocks](./rendering.md#your-own-blocks) and [`examples/frontend/custom-block`](../examples/frontend/custom-block/).
