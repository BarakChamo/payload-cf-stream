# Viewing stats

Read how often and how long each video is watched, from the provider that hosts it. Stats come back in one shape for every provider, through the server API or a REST endpoint. Showing them in the admin is planned.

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

**Caching:** providers rate-limit their analytics APIs, so results are kept in Payload's key-value store for `stats.cacheSeconds` (default 900, 15 minutes). Named ranges share an entry until it expires; `refresh=true` (or `{ refresh: true }`) asks the provider again.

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
| Watch time | ✔ minutes delivered by the CDN (sampled) | ✔ playing time | ✔ time watched, as Bunny's player reports it |
| Unique viewers | ✘ | ✔ | ✘ |
| Countries | ✔ | ✔ | ✔ |
| Retention | ✘ | ✔ (Mux's engagement heatmap) | ✔ (Bunny's heatmap, relative to the most-watched point, all time) |
| By hour | ✔ | ✔ | ✔ |
| History | 92 days | 100 days | 1 year |
| Library totals | ✔ | ✔ | ✔ |
| Extra setup | an API token with **Account Analytics: Read** | a token with **Mux Data** read access, and Mux Data in your player | none |
| Counts any player | ✔ | only players running a Mux Data SDK | only Bunny's player (not documented; hls.js on the CDN playlist counted nothing in a test) |

Details, setup and limits are in each provider's guide: [Cloudflare](./providers/cloudflare.md#viewing-stats), [Mux](./providers/mux.md#viewing-stats), [Bunny](./providers/bunny.md#viewing-stats). These are as documented by the providers in December 2026; check their docs for changes.

## Custom providers

Declare `capabilities.stats` (`{ metrics, historyDays, granularities, library }`) and implement `stats.video(ref, query)`, plus `stats.library(query)` when `library` is true. The core resolves the range, clamps it to `historyDays` and caches the result. `fillSeries()` and `statsBuckets()` from the package root help build a series with no gaps.
