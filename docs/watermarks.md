# Watermarks

Watermark profiles let editors burn a logo into videos while they're encoded. Editors manage the profiles in the admin and choose one when they upload, and you can set a default in the plugin options.

Watermarks are part of the encoded video. They can't be changed or removed after the upload. To change a video's watermark, replace the video. Changing or deleting a profile doesn't change videos already uploaded with it.

## Turning it on

```ts
videoPlugin({
  providers: [cloudflareStream({ … }), muxVideo({ … })],
  watermarks: {
    default: 'Brand logo', // the name of the profile new videos get, unless the upload picks another one or none
    imageCollection: 'media', // optional: pick images from an upload collection (default: `poster.imageCollection`)
  },
})
```

`watermarks: true` turns the feature on with the defaults. It's off by default. When it's on, the plugin adds:

- **A `video-watermarks` collection** (`watermarks.slug`) with a name, an image (from `imageCollection`) or an image URL, a position, a margin, a size and an opacity.
- **A "Watermark" choice in the uploader**: in the videos list (single and bulk uploads) and when you replace a video. It appears only for providers that support watermarks, once a profile exists. The choice says that the watermark can't be changed afterwards.
- **A read-only `watermark` relationship on each video**, in the sidebar: the profile the video was encoded with.
- **`GET /api/videos/watermarks/options`**: the profiles the caller may choose and the default's id, for your own upload UI.

| Option | Default | Description |
| --- | --- | --- |
| `watermarks.default` | (none) | The `name` of the profile new videos get when the upload doesn't choose. If it doesn't exist, videos upload without a watermark and a warning is logged |
| `watermarks.imageCollection` | `poster.imageCollection` | An upload collection to pick images from. Without it, editors enter an image URL |
| `watermarks.access` | see below | Access control for the collection, passed to Payload |
| `watermarks.slug` | `video-watermarks` | Collection slug |
| `watermarks.adminGroup` | `collection.adminGroup` | Admin sidebar group |
| `watermarks.override` | (none) | `(collection) => collection`: last chance to change the generated collection |

## Profiles

| Field | Default | Notes |
| --- | --- | --- |
| Name | (required, unique) | Shown in the uploader; `watermarks.default` refers to it |
| Image, or Image URL | (required) | The provider downloads the image, so it must be at a public URL. Images from local storage get your `serverURL` (or the request's address) in front, which providers can't reach in local development: use an image URL there |
| Position | top right | Top left, top right, bottom left, bottom right or center |
| Margin | 5% | Space to the edges, in percent of the video's width (ignored for center) |
| Size | 15% | The image's width, in percent of the video's width |
| Opacity | 100% | |

Use a PNG with transparency. Cloudflare takes PNG files up to 2 MiB; Mux takes PNG or JPEG up to 4096×4096.

## Choosing a watermark when uploading

Every way of creating a video takes a `watermark`: a profile id, `null` for none, or nothing for the default.

```ts
await getVideo(payload).uploadFile({ file, filename: 'intro.mp4', watermark: logo.id })
await getVideo(payload).importFromUrl({ url, watermark: null }) // no watermark, even with a default
```

```http
POST /api/videos/upload
{ "filename": "intro.mp4", "size": 1048576, "watermark": "6751…" }
```

In the browser, `uploadVideoFile(api, file, { watermark })`, `useUploadQueue(api, { watermark })` and `<BulkUploader watermark>` pass it on. The uploader of a `videoField()` uses the default.

The uploader may only choose profiles they can read. A profile id for a provider without watermarks is refused with `501`; the default is skipped there.

## Providers

| | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- |
| Per-video watermarks | ✓ watermark profiles | ✓ overlay per asset | — |
| How | The plugin creates a Cloudflare profile from each watermark when it's saved (`POST /stream/watermarks` with the image URL), and new videos get its `watermark.uid` | The watermark is sent as an `overlay_settings` input with every new asset (`new_asset_settings.inputs` for uploads) | Bunny's watermark is a library setting that applies to every video |
| Capability | `watermarks: 'profiles'` | `watermarks: 'overlay'` | none |

- **Cloudflare** profiles can't be edited. When a profile's image, position, margin, size or opacity changes, the plugin creates a new Cloudflare profile and deletes the old one; a new name keeps it. Deleting the profile document deletes the Cloudflare profile. If Cloudflare refuses the image (not a PNG, too large, unreachable), the save fails with Cloudflare's message. A provider added later gets its profile at the first upload that uses it. `upload.watermarkUID` of `cloudflareStream()` still applies to uploads that choose no watermark when there's no default; choosing "none" (`watermark: null`) leaves it out too.
- **Mux** keeps no profiles: the settings go with each upload. Mux measures the vertical margin against the video's height and the horizontal one against its width, so on a 16:9 video a 5% margin is a little larger at the top and bottom than with Cloudflare. Mux asks that the image stays at its URL for the life of the asset.
- **Bunny** has no per-video watermark. Set the library's watermark in the Bunny dashboard (your library → Encoding → Watermark); it applies to every video encoded afterwards. The plugin doesn't change library settings, and the uploader shows no watermark choice for Bunny videos.

## Access

By default, users with unrestricted `update` access to the videos collection manage profiles, and users who may create or update videos read them (to choose one). Pass `watermarks.access` to change it, e.g. `{ create: isAdmin, update: isAdmin, delete: isAdmin }`. The videos collection's own access doesn't change.

## Custom providers

Declare `capabilities.watermarks`:

- `'overlay'`: read `input.watermark` (a `WatermarkSpec`: `imageUrl`, `position`, `margin`, `scale`, `opacity` in percent, and `name`) in `createDirectUpload`, `importFromUrl` and `uploadFile`. `null` means no watermark.
- `'profiles'`: also implement `watermarks.createProfile(spec)` (resolving the profile id) and `watermarks.deleteProfile(id)`. Uploads then get `input.watermark.profileId`.
