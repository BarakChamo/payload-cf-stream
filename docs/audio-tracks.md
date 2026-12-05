# Audio tracks

Add dubs, other languages or audio descriptions to a video. The provider adds each track to the video's HLS stream, so viewers pick it from their player's audio menu. The video's own audio stays as it is and isn't listed.

| | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- |
| Add from a URL | ✓ | ✓ (needs a language tag) | — |
| Rename | ✓ | ✓ | — |
| Choose the default track | ✓ (can't be undone, see below) | — (the video's own audio is the default) | — |
| Delete | ✓ (not the default track) | ✓ | — |

Bunny Stream has no per-video audio track API: a library with **Multi-audio track support** turned on plays the audio streams already in the uploaded file. The panel and endpoints aren't there for Bunny videos (`501`).

## In the admin

Once a video is ready, its edit view has an **Audio tracks** panel below the poster section. Payload renders fields when they scroll into view, so it appears as you scroll down.

- **Add:** a name (shown in players' audio menus), a language tag (`es`, `pt-BR`; required on Mux) and the URL of the audio file (MP3, M4A, WAV…). With `audioTracks.sourceCollection`, editors can upload the file instead.
- **Status:** the provider downloads and encodes the file; the panel shows `processing` until it's ready (usually seconds to a minute).
- **Rename, make default, delete:** where the provider allows them.

Who can do what follows captions: anyone who can read the video can list its tracks, and changes need update access to the video plus `access.manage` if you set it.

## Where the files come from

Providers download audio tracks from a URL; the file never passes through Payload. Audio files are large, so the plugin doesn't store them itself (caption files, which are small, are kept briefly in Payload's KV store for Mux; audio isn't).

### From a URL

Any public http(s) URL works, e.g. a file in an S3 or R2 bucket or on a CDN. **Cloudflare** needs the server to answer `HEAD` and range requests, as it does for imports.

### From an upload collection

```ts
videoPlugin({
  providers: [cloudflareStream({ … })],
  audioTracks: { sourceCollection: 'media' },
})
```

The panel gets an **Upload audio file** button: the file is uploaded to `media` (Payload's REST API, with the editor's access), then the provider downloads it from the file's URL. Editors can only use files they can read.

The provider fetches the file without a Payload session, so it must be reachable from the internet:

- **Storage adapters** (S3, R2, Vercel Blob…) with public URLs work as they are.
- **Payload's local storage** serves `/api/media/file/…` through the collection's `read` access: make it public (`access: { read: () => true }`) and set `serverURL` to your public address. Against `localhost` the providers can't reach it (the fakes don't try).
- **Private storage:** return a short-lived signed URL from `audioTracks.sourceUrl`:

```ts
audioTracks: {
  sourceCollection: 'media',
  sourceUrl: ({ doc }) => presignGetUrl(`media/${String(doc.filename)}`, { expiresIn: 3600 }),
}
```

`sourceUrl` returns a URL, or `undefined` to fall back to the file's own `url` (made absolute with `serverURL`).

## Defaults

- **Cloudflare:** making a track the default unsets the others, and the change is permanent in one sense: Cloudflare ignores `default: false`, so a default can only move to another added track, never back to the video's own audio, and a default track can't be deleted. Delete the video (or replace it) to start over. The panel hides **Delete** on the default track. Players read the default from the HLS manifest (`DEFAULT=YES`).
- **Mux:** the video's own (primary) audio is always the default. Players such as Video.js and Mux Player show the other tracks in their menu.

## API

REST (see the [API reference](./api.md#rest-endpoints)):

```http
GET    /api/videos/:id/audio-tracks
POST   /api/videos/:id/audio-tracks             { "label": "Español", "language": "es", "url": "https://…/es.m4a" }
POST   /api/videos/:id/audio-tracks             { "label": "Français", "language": "fr", "source": "<media id>" }
PATCH  /api/videos/:id/audio-tracks/:trackId    { "label": "Español (ES)" } or { "default": true }
DELETE /api/videos/:id/audio-tracks/:trackId
```

Responses carry `audioTracks`, the video's tracks: `{ id, label, language?, default, status }` with `status` `processing`, `ready` or `error`. Names are unique per video (`409` otherwise). Every call mirrors the list onto the document's hidden `audioTracks` field (`trackId`, `label`, `language`, `isDefault`, `status`).

Server API:

```ts
const videos = getVideo(payload)
await videos.addAudioTrack(doc, { label: 'Español', language: 'es', url }, req)
await videos.syncAudioTracks(doc, req)
await videos.updateAudioTrack(doc, trackId, { label: 'Español (ES)' }, req)
await videos.deleteAudioTrack(doc, trackId, req)
```

`createPluginApi()` has `audioTracks()`, `addAudioTrack()`, `updateAudioTrack()` and `deleteAudioTrack()` for your own UI.

## Players

Nothing changes on the frontend: the tracks are part of `source.hls`. hls.js exposes them as `hls.audioTracks` (switch with `hls.audioTrack = index`); Video.js, Vidstack, Mux Player and Safari's native player show an audio menu. Iframe players (Cloudflare's, player.mux.com) show their own menu.

## Turning it off

`audioTracks: false` removes the endpoints and the panel. The document's `audioTracks` field stays, so your schema doesn't change.

## Testing

The fake Cloudflare and Mux providers emulate the audio track APIs, including Cloudflare's default rules. They don't download the file: they record its URL (`fake.audioSources`) and mark the track ready after the processing delay.
