/** Cloudflare token details: self-signed JWT claims, access rules and the /token API fallback. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { decodeStreamToken } from '../../../src/providers/cloudflare/signing.js'
import { createVideoDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'

describe('Cloudflare playback with a self-signing key', () => {
  let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
  let keyId: string

  beforeAll(async () => {
    ctx = await setupCloudflarePayload({
      pluginOptions: { playback: { expiresIn: 120 } },
      providerOptions: (fake) => {
        const signing = fake.localSigningOptions() as { signingKey: { keyId: string } }
        keyId = signing.signingKey.keyId
        return { ...signing, playback: { accessRules: [{ action: 'allow', country: ['US'], type: 'ip.geoip.country' }] } }
      },
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
  })

  it('self-signs RS256 tokens with the Cloudflare claims', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { signedPlayback: true })
    // Unsigned access is blocked
    expect((await fetch(`${ctx.fake.deliveryBaseUrl}/${assetId}/manifest/video.m3u8`)).status).toBe(401)

    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=60`, { as: 'viewer' })
    const body = (await res.json()) as Record<string, any>
    const { header, payload } = decodeStreamToken(body.token)
    expect(header.kid).toBe(keyId)
    expect(payload.sub).toBe(assetId)
    expect(payload.accessRules).toEqual([{ action: 'allow', country: ['US'], type: 'ip.geoip.country' }])
    expect((payload.exp as number) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(60)
    expect(body.urls.hls).toContain(`/${body.token}/manifest/video.m3u8`)
    expect(body.urls.dash).toContain(`/${body.token}/manifest/video.mpd`)
    expect((await fetch(body.urls.hls)).status).toBe(200)
  })

  it('returns Cloudflare delivery URLs for public videos', async () => {
    const { assetId, doc } = await createVideoDoc(ctx)
    const body = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).json()) as Record<string, any>
    expect(body.urls.hls).toBe(`${ctx.fake.deliveryBaseUrl}/${assetId}/manifest/video.m3u8`)
    expect(body.urls.watch).toBe(`${ctx.fake.deliveryBaseUrl}/${assetId}/watch`)
  })

  it('passes per-call access rules through getPlayback', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    const { getVideo } = await import('../../../src/service.js')
    const rules = [{ action: 'block', ip: ['10.0.0.0/8'], type: 'ip.src' }]
    const playback = await getVideo(ctx.payload).getPlayback(doc, { providerOptions: { accessRules: rules } })
    expect(decodeStreamToken(playback.token!).payload.accessRules).toEqual(rules)
  })
})
