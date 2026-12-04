/** Cloudflare viewing stats through the plugin's endpoints, against the fake GraphQL Analytics API. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createVideoDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'

let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

beforeAll(async () => {
  ctx = await setupCloudflarePayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})
beforeEach(() => {
  ctx.fake.minutesViewed.length = 0
  ctx.fake.denyAnalytics = false
})

const ago = (days: number) => new Date(Date.now() - days * 86_400_000)

type Stats = {
  countries: { country: string; watchTimeSeconds: number }[]
  definitions: Record<string, string>
  provider: string
  series: { t: string; views?: number; watchTimeSeconds: number }[]
  totals: Record<string, number>
}

describe('Cloudflare viewing stats', () => {
  it('reports one video’s minutes delivered, by day and country, without views', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const other = await createVideoDoc(ctx)
    ctx.fake.addMinutesViewed(
      { country: 'US', minutes: 5, time: ago(0.1), uid: assetId },
      { country: 'DE', minutes: 2, time: ago(3), uid: assetId },
      { country: 'US', minutes: 1, time: ago(3), uid: assetId },
      { country: 'FR', minutes: 9, time: ago(1), uid: other.assetId },
    )
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/stats?range=7d`, { as: 'editor' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Stats
    expect(body.provider).toBe('cloudflare')
    expect(body.totals).toEqual({ watchTimeSeconds: 480 })
    expect(body.series).toHaveLength(7)
    expect(body.series.filter((p) => p.watchTimeSeconds).map((p) => p.watchTimeSeconds)).toEqual([180, 300])
    expect(body.series[0]).not.toHaveProperty('views')
    expect(body.countries).toEqual([
      { country: 'US', watchTimeSeconds: 360 },
      { country: 'DE', watchTimeSeconds: 120 },
    ])
    expect(body.definitions.watchTime).toMatch(/Cloudflare's CDN/)
  })

  it('splits ranges over 32 days into several queries and merges them', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    ctx.fake.addMinutesViewed(
      { country: 'GB', minutes: 3, time: ago(80), uid: assetId },
      { country: 'GB', minutes: 4, time: ago(50), uid: assetId },
      { country: 'JP', minutes: 1, time: ago(2), uid: assetId },
    )
    const before = ctx.fake.requests.length
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/stats?range=90d`, { as: 'editor' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Stats & { clamped: boolean }
    expect(body.clamped).toBe(false)
    expect(body.series).toHaveLength(90)
    expect(body.totals.watchTimeSeconds).toBe(480)
    expect(body.countries).toEqual([
      { country: 'GB', watchTimeSeconds: 420 },
      { country: 'JP', watchTimeSeconds: 60 },
    ])
    // One GraphQL request for all three chunks (the fake rejects any query wider than 32 days).
    expect(ctx.fake.requests.slice(before).filter((r) => r.path === '/client/v4/graphql')).toHaveLength(1)
  })

  it('reports by hour, and library-wide', async () => {
    const { assetId } = await createVideoDoc(ctx)
    ctx.fake.addMinutesViewed({ country: 'US', minutes: 2, time: ago(0.5), uid: assetId }, { country: 'CA', minutes: 1, time: ago(0.5), uid: 'elsewhere' })
    const res = await ctx.api('GET', `/${SLUG}/stats/library?provider=cloudflare&range=7d&granularity=hour&refresh=true`, { as: 'admin' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Stats & { granularity: string }
    expect(body.granularity).toBe('hour')
    expect(body.series).toHaveLength(7 * 24)
    expect(body.totals.watchTimeSeconds).toBe(180)
    expect(body.countries.map((c) => c.country)).toEqual(['US', 'CA'])
  })

  it('explains a token without Account Analytics: Read', async () => {
    const { doc } = await createVideoDoc(ctx)
    ctx.fake.denyAnalytics = true
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/stats?range=30d&refresh=true`, { as: 'editor' })
    // A provider failure, not the caller's: 502 with Cloudflare's details.
    expect(res.status).toBe(502)
    const body = (await res.json()) as { errors?: { message: string }[]; message?: string; providerErrors?: unknown[] }
    const message = JSON.stringify(body)
    expect(message).toMatch(/Account Analytics: Read/)
    expect(message).toMatch(/analyticsToken/)
    expect(message).toMatch(/not authorized for that account/)
  })
})
