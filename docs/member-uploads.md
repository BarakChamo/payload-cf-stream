# Member uploads

This guide covers letting your site's users upload their own videos from the frontend, with limits, review before publishing, and notifications when a video is ready.

Everything here is opt-in. The plugin never changes the videos collection's access on its own: you decide who may upload, see and edit videos.

A complete, tested example is in [`examples/frontend/member-upload`](../examples/frontend/member-upload), configured in [`dev/payload.config.ts`](../dev/payload.config.ts).

## 1. Configure the plugin

```ts
import type { Access } from 'payload'
import { approvedOrOwner, ownerOr, videoPlugin } from 'payload-video-streaming'

const isAdmin: Access = ({ req }) => req.user?.collection === 'users'

videoPlugin({
  providers: [/* … */],

  // Who uploaded each video: an `owner` relationship to your members collection.
  ownership: { relationTo: 'members' },

  // Hold member uploads for review. Admin users are moderators, and their own uploads are approved.
  moderation: true,

  collection: {
    access: {
      create: ({ req }) => Boolean(req.user), // any signed-in user may upload
      read: approvedOrOwner({ or: isAdmin, ownerCollection: 'members' }),
      update: ownerOr(isAdmin, { collection: 'members' }),
      delete: ownerOr(isAdmin, { collection: 'members' }),
    },
  },

  upload: {
    maxFileSize: 2 * 1024 ** 3, // 2 GB
    allowedTypes: ['video/*', '.mkv', '.mov'],
    maxDurationSeconds: 15 * 60, // enforced by providers that support it (Cloudflare)
    // Your own rules, e.g. a quota. Return true, or a message to refuse the upload.
    validate: async ({ req }) => {
      if (req.user?.collection !== 'members') return true
      const { totalDocs } = await req.payload.count({
        collection: 'videos',
        where: { owner: { equals: req.user.id } },
        req,
        overrideAccess: true,
      })
      return totalDocs < 5 || 'You can upload up to 5 videos.'
    },
  },

  hooks: {
    onReady: async ({ doc, req }) => {
      // e.g. email the owner, or queue a job
    },
  },
})
```

### What each option does

- **`ownership`** adds an `owner` relationship and fills it from `req.user` when a video is created.
  - Users can't set or change it through the API. Only `ownership.canAssign` users can (default: nobody), plus server code without a user.
  - `relationTo` defaults to your admin user collection.
- **`moderation`** adds a `moderation` field: `pending`, `approved` or `rejected`.
  - New videos are `approved` when the uploader can moderate, otherwise `pending`.
  - Only moderators change it. By default, that's users of the admin user collection; set `moderation.canModerate` to change this.
  - The field only records the decision. Your read access decides what's hidden.
- **The access helpers** combine as you need:
  - **`approvedOrOwner()`:** approved videos for everyone, plus each user's own.
  - **`ownerOr(access)`:** `access`, or the user's own videos.
  - **`isVideoOwner()`, `isApprovedVideo()` and `anyOf(...access)`:** the building blocks.
- **The upload rules** run in `POST /upload` and `POST /import`, before anything reaches the provider:
  - Too-large files get `413`.
  - Other file types get `415`.
  - A message from `validate` gets `400`.
  - Server code calling `getVideo(payload).createUpload()` directly is trusted and skips them.

Read access also covers playback: users who can't read a video can't get its playback URLs or tokens.

## 2. Add an upload form

`VideoUploader` from `payload-video-streaming/react` is an unstyled form. It sends the file straight to the provider with the signed-in user's session, then follows processing until the video is ready:

```tsx
'use client'
import { VideoUploader } from 'payload-video-streaming/react'

export const UploadForm = () => (
  <VideoUploader
    maxFileSize={2 * 1024 ** 3} // mirror upload.maxFileSize to refuse big files before uploading
    onUploaded={({ id }) => console.log('uploaded', id)}
    onReady={(doc) => console.log('ready', doc.title)}
  />
)
```

- **Styling:** style it with the `pvs-uploader*` class names and `data-phase` (`idle`, `uploading`, `processing`, `ready`, `error`).
- **Custom UI:** render your own with `children={(state, { pause, resume, cancel, reset }) => …}`.
- **Status updates:** while processing, it polls the video document. Make sure something updates it: [webhooks](../README.md#status-updates-and-webhooks), or `syncPendingTask`. Without either, pass `sync`, which asks the provider on every poll; the user needs update access to their video.

**Building your own upload UI:**

- `useVideoStatus(id)` follows a video until it's ready.
- `useVideoUpload(api)` handles one upload.
- `useUploadQueue(api)` handles several files at once.
- `uploadVideoFile(api, file)` is the engine underneath, without React.
- `createPluginApi('/api', 'videos')` builds the `api` they take.

## 3. React to status changes

`hooks.afterStatusChange`, `hooks.onReady` and `hooks.onError` run after a video's status changes, whatever changed it: a webhook, a sync, the sync-pending task or a new upload.

- **When they run:** after the change is saved, inside the same request, so keep them quick or queue a Payload job.
- **Arguments:** `{ doc, previousDoc, previousStatus, status, req }`.
- **Errors:** they're logged, and they never undo the change.

## In the admin

- Owner and review state show in the video's sidebar. Users who can't change them see them read-only.
- To review uploads, filter the videos list by `moderation` (for example "Pending review").
