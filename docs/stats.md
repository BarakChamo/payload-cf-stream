# Viewing stats

Read how often and how long each video is watched, from the provider that hosts it. Stats come back in one shape for every provider, through the server API, a REST endpoint, or the "Viewing stats" panel on each video in the admin.

## In the admin

Each video's edit view has a **Viewing stats** panel below the poster section (a `viewingStats` UI field), for users who may read stats (`access.stats`). It loads when it's open and in view, and shows tables:

- **Totals:** views, watch time, unique viewers and average watch time per view, as far as the provider reports them.
- **By day:** days with activity, newest first, or every day of the range.
- **Countries:** views, watch time and share; the top 10, or all.
- **Audience retention:** the share still watching at every tenth of the video, for providers with a heatmap.

It switches between the last 7, 30 and 90 days (only ranges the provider keeps), refreshes on demand, and says what the provider's numbers mean and when they were fetched. Configure it with `stats.admin`:

```ts
videoPlugin({
  stats: {
    admin: {
      sections: ['totals', 'daily'], // tables to show, in this order (default: totals, daily, countries, retention)
      collapsed: true,                // start closed; nothing loads until it's opened
    },
    // admin: false → no panel (the API still works)
  },
  // …
})
```

For custom admin views, `payload-video-streaming/client` exports the panel (`VideoStatsPanel`, given an API client and a video id) and the field (`VideoStatsField`).

## Reading stats

From server code:

```ts
import { getVideo } from 'payload-video-streaming'

const stats = await getVideo(payload).stats(videoId, { range: '30d' })
// { provider, from, to, granularity, totals: { views, watchTimeSeconds, … }, series: [{ t, views, watchTimeSeconds }], countries, retention, definitions, cached, fetchedAt }

const library = await getVideo(payload).libraryStats({ provider: 'mux', range: '7d' })
```

Over REST:

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/videos/:id/stats` | One video. Query: `range` (`7d`, `30d`, `90d`; default `30d`) or `from`/`to` (ISO dates), `granularity` (`day` or `hour`), `refresh=true` to skip the cache |
| `GET` | `/api/videos/stats/library` | A provider's library-wide totals. Query: the same, plus `provider` (default: the default provider) |

**Who can read them:** by default, users with `update` access to the video, and for library stats users with unrestricted `update` access. Set `access.stats` to change it, for example to let anyone with read access see stats:

```ts
videoPlugin({
  access: { stats: ({ req }) => Boolean(req.user) },
  // …
})
```

From the browser (your own pages, or admin components), with the plugin's typed client:

```ts
import { createPluginApi } from 'payload-video-streaming/react'

const api = createPluginApi('/api', 'videos')
const stats = await api.stats(videoId, { range: '7d' })
const library = await api.libraryStats({ provider: 'bunny' })
```

The admin also knows which providers serve stats and what they report: `capabilities.stats` of each provider in the collection's client config (it's `false` where stats are turned off).

**Caching:** providers rate-limit their analytics APIs, so results are kept in Payload's key-value store for `stats.cacheSeconds` (default 900, 15 minutes). Named ranges share an entry until it expires; `refresh=true` (or `{ refresh: true }`) asks the provider again.

## Configuration

Stats are on for every provider that reports them. Everything is optional:

```ts
videoPlugin({
  stats: {
    cacheSeconds: 900,        // how long results are reused; 0 turns caching off
    defaultRange: '30d',      // when a request names no range: '7d', '30d' or '90d'
    providers: ['bunny'],     // only these providers serve stats (e.g. when a token can't read analytics)
  },
  access: { stats: ({ req, doc }) => … }, // who may read them (see above)
  // …
})
```

`stats: false` turns stats off: no endpoints, and `stats()` answers 404. With `videoOptionsFromEnv()`: `VIDEO_STATS=false`, `VIDEO_STATS_CACHE_SECONDS`, `VIDEO_STATS_DEFAULT_RANGE` and `VIDEO_STATS_PROVIDERS` (comma-separated ids).

Provider credentials that analytics need, such as Cloudflare's optional `analyticsToken`, are set on the provider; see its guide.

## The result

| Field | Meaning |
| --- | --- |
| `totals` | `views`, `watchTimeSeconds` and `uniqueViewers` over the range, when the provider reports them |
| `series` | One point per day (or hour) with `t` (bucket start, UTC), `views` and `watchTimeSeconds`. Every bucket is present; quiet ones are `0` |
| `countries` | Per country (ISO 3166-1 alpha-2), most watched first |
| `retention` | Audience retention: the share of viewers still watching at evenly spaced points through the video (`0`–`1`). Providers with a heatmap only |
| `definitions` | What `views`, `watchTime` and `uniqueViewers` mean at this provider. Show it next to the numbers |
| `clamped` | The range started before the provider's history and was shortened |
| `cached`, `fetchedAt` | Whether the result came from the cache, and when the provider was asked |

A metric the provider doesn't report is left out, never reported as `0`.

## Providers measure different things

| | Cloudflare Stream | Mux | Bunny Stream |
| --- | --- | --- | --- |
| Views | ✘ | ✔ | ✔ |
| Watch time | ✔ minutes delivered by the CDN (sampled) | ✔ playing time (excludes startup, rebuffering, seeking) | ✔ time watched, as Bunny's player reports it |
| Unique viewers | ✘ | ✔ | ✘ |
| Countries | ✔ | ✔ | ✔ |
| Retention | ✘ | ✔ (Mux's engagement heatmap, beta) | ✔ (Bunny's heatmap, relative to the most-watched point, all time) |
| By hour | ✔ | ✔ | ✔ |
| History | 91 days (Cloudflare keeps 92) | 100 days | 1 year |
| Library totals | ✔ | ✔ | ✔ |
| Extra setup | an API token with **Account Analytics: Read** (`analyticsToken`) | a token with **Mux Data** read access, and Mux Data in your player | none |
| Counts any player | ✔ | only players running a Mux Data SDK (Mux Player has one; `monitorMuxData` adds `mux-embed` to yours) | only Bunny's player (not documented; hls.js on the CDN playlist counted nothing in a test) |

Details, setup and limits are in each provider's guide: [Cloudflare](./providers/cloudflare.md#viewing-stats), [Mux](./providers/mux.md#viewing-stats), [Bunny](./providers/bunny.md#viewing-stats). These are as documented by the providers in December 2026; check their docs for changes.

## How quickly numbers appear

In a live check on 2026-12-04 (`npm run live:stats`: a short clip played three times on each provider), all three providers reported the plays within six minutes of playback starting, through `stats()`. Providers don't promise a delay, so allow more under load. The cache (`stats.cacheSeconds`) adds up to its own length on top; pass `refresh` to skip it.

## Custom providers

Declare `capabilities.stats` (`{ metrics, historyDays, granularities, library }`) and implement `stats.video(ref, query)`, plus `stats.library(query)` when `library` is true. The core resolves the range, clamps it to `historyDays` and caches the result. `fillSeries()` and `statsBuckets()` from the package root help build a series with no gaps.
