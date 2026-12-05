# Orphan cleanup

Deleting a video document deletes its provider video. Some videos still end up referenced by no document:

- the provider call failed when the document was deleted (an outage, a revoked token)
- documents deleted with `deleteFromProvider: false`
- videos uploaded straight to the provider, or left by another tool

Orphan cleanup finds these videos and, when you ask it to, deletes them. It works the same for Cloudflare Stream, Mux and Bunny Stream.

- [What counts as an orphan](#what-counts-as-an-orphan)
- [Shared accounts: the creator filter](#shared-accounts-the-creator-filter)
- [From the command line](#from-the-command-line)
- [From code](#from-code)
- [On a schedule](#on-a-schedule)
- [Options](#options)

## What counts as an orphan

The cleanup lists every video at each provider (page by page) and keeps the ones that no document in the videos collection references:

- **Referenced** means a document's `assetId` or `replacedAssetId` (a previous video kept until its replacement is ready) is the video's id. For Mux, a document still waiting for its upload (it only knows the upload id) also counts.
- **Grace period.** Videos created in the last `olderThanDays` days (default 7) are skipped, so uploads in progress are never removed. Videos without a creation date are skipped too.
- **Failed deletes.** When deleting a document's provider video fails, the plugin records the video in Payload's KV store instead of retrying in the delete request. The next cleanup includes it whatever its age or creator, and forgets it once it's deleted or gone.

Only the videos collection is checked. If other collections or other apps store provider ids directly, keep their videos out with a creator filter.

## Shared accounts: the creator filter

If other apps use the same Cloudflare account, Mux environment or Bunny library, set a creator so the cleanup only considers this site's videos:

```ts
videoPlugin({
  providers,
  upload: { creator: () => 'my-site' }, // stored on every new video
  orphans: { creator: 'my-site' },      // only these are considered
})
```

- **Default.** `orphans.creator` if set. Otherwise, if `upload.creator` returns a value for a request without a user (a constant, like above), that value. Otherwise every video is considered: the default `creator` is the uploading user's id, which can't tell this site's videos from another app's.
- **Where it's stored.** Cloudflare's `creator` field, Mux's `meta.creator_id` and Bunny's `creator` meta tag. Cloudflare filters on its side; for Mux and Bunny the plugin filters each page.
- **Per run.** `creator: 'x'` (CLI `--creator x`) filters by another value, and `creator: null` (`--all-creators`) considers every video.

Videos uploaded before you set `upload.creator` don't carry it, so a filtered cleanup won't find them. Run it once with `--all-creators` (a dry run) to see them.

## From the command line

```bash
npx payload-video-streaming orphans              # dry run: list what would be deleted
npx payload-video-streaming orphans --delete     # delete them
```

It loads your Payload config like Payload's own CLI: `--config <path>`, else `PAYLOAD_CONFIG_PATH`, else Payload's usual locations, with your `.env` loaded. TypeScript configs load through `tsx`, which Payload already depends on. It works on Payload 3 and 4.

| Flag | Default | |
| --- | --- | --- |
| `--delete` | off | Delete the orphans. Without it nothing is deleted |
| `--older-than <days>` | `orphans.olderThanDays` (7) | Skip videos newer than this |
| `--creator <value>` | `orphans.creator` | Only videos with this creator |
| `--all-creators` | | Every video, whoever created it |
| `--provider <id>` | all | Only this provider |
| `--config <path>` | | Your Payload config |
| `--json` | | Print the result as JSON |

```text
Checked 214 video(s) on cloudflare (creator "my-site", older than 7 day(s)).
Skipped 2 unreferenced video(s) newer than 7 day(s).
2 orphaned video(s) would be deleted:
  cloudflare  5d5bc37ffcf54c9b82e996823bffbb81  "Launch teaser"  created 2026-10-02, 48.2 MB, 1:35, creator my-site
  cloudflare  ea95132c15732412d22c1476fa83f27a  "Old intro"  created 2026-09-14, 12.0 MB, 0:21, creator my-site, delete failed earlier
Dry run: nothing was deleted. Run again with --delete to delete them.
```

The command exits with `1` when a delete fails. Failed videos are tried again on the next run.

## From code

```ts
import { getVideo } from 'payload-video-streaming'

const videos = getVideo(payload)
const report = await videos.cleanupOrphans()                 // dry run
const result = await videos.cleanupOrphans({ dryRun: false, olderThanDays: 30, provider: 'mux' })
```

| Argument | Default | |
| --- | --- | --- |
| `dryRun` | `true` | `false` deletes the orphans |
| `olderThanDays` | `orphans.olderThanDays` (7) | Grace period in days |
| `creator` | see [above](#shared-accounts-the-creator-filter) | A creator, or `null` for every video |
| `provider` | every provider that can list videos | One provider id |
| `req` | a local request | Pass it inside hooks and endpoints |

The result (`CleanupOrphansResult`) has `orphans` (each with `provider`, `assetId`, `title`, `createdAt`, `size` and `duration` where the provider reports them, `creator`, `status`, `reason` (`unreferenced` or `failedDelete`), `deleted` and `deleteError`), plus `scanned`, `recent`, `deleted`, `failed`, the `creator` filter used and `dryRun`.

The server API is trusted code, like the rest of `getVideo()`. There's no REST endpoint for it.

In a script run with `npx payload run`, get `payload` from `getPayload({ config })` and call the same method.

## On a schedule

```ts
videoPlugin({
  providers,
  orphans: {
    creator: 'my-site',
    task: { cron: '0 3 * * 0' },                 // Sundays at 03:00: report only
    // task: { cron: '0 3 * * 0', dryRun: false }, // …or delete
  },
})
```

`orphans.task` registers a Payload jobs task (`videoCleanupOrphans`), off by default. Like `syncPendingTask`, `cron` adds the schedule and a `jobs.autoRun` entry; without it, queue the task yourself. It only reports unless you set `dryRun: false`: each orphan is logged, and the job's output has the counts.

## Options

| Option | Default | |
| --- | --- | --- |
| `orphans.creator` | see [above](#shared-accounts-the-creator-filter) | Only consider videos with this creator. `false`: every video |
| `orphans.olderThanDays` | `7` | Grace period in days |
| `orphans.task` | off | `true`, or `{ cron, queue, schedule, autoRun, slug, dryRun }` as for `syncPendingTask`. `dryRun` defaults to `true` |
