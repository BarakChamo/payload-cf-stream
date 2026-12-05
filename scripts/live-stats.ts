/**
 * Live check of viewing stats through the plugin, against the real accounts in .env: imports a short
 * sample to each provider, plays it in WebKit (three sessions, each in the provider's own player; Cloudflare
 * counts any player, so it plays the HLS URL), then polls `getVideo(payload).stats()` until numbers
 * appear (up to 30 minutes). The documents and provider videos are deleted afterwards.
 *
 * Usage: npm run live:stats [-- cloudflare mux bunny] [--mux-embed]
 * `--mux-embed` plays Mux videos with hls.js and `mux-embed` (started by `monitorMuxData`, with the
 * environment key from MUX_DATA_ENV_KEY if set) instead of the Mux Player iframe.
 * Needs Playwright's WebKit (`npx playwright install webkit`): unlike Playwright's Chromium, it plays H.264.
 */
import { webkit } from '@playwright/test'
import { createRequire } from 'node:module'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getPayload } from 'payload'

import '../test/helpers/env.js'
import '../test/helpers/dns-over-https.js' // when VIDEO_LIVE_DNS_OVER_HTTPS=true

process.env.DEV_DB_FILE = path.join(mkdtempSync(path.join(tmpdir(), 'pvs-live-stats-')), 'live.db')
process.env.DEV_AUTOLOGIN = '0'

const { default: config } = await import('../dev/payload.config.js')
const { getVideo } = await import('../src/index.js')
const { getVideoSource } = await import('../src/frontend/source.js')
const { muxDataMetadata } = await import('../src/frontend/muxData.js')
const require = createRequire(import.meta.url)

const SAMPLE = 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
const SESSIONS = 3
const SESSION_MS = 35_000
const POLL_MINUTES = 30

const payload = await getPayload({ config })
const videos = getVideo(payload)
const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)
const useMuxEmbed = process.argv.includes('--mux-embed')
const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const providers = videos.providers.all.map((p) => p.id).filter((id) => (wanted.length ? wanted.includes(id) : true))
log('providers:', providers.join(', ') || '(none configured)')

type Doc = Awaited<ReturnType<typeof videos.importFromUrl>>
const docs = new Map<string, Doc>()
try {
  for (const provider of providers) {
    docs.set(provider, await videos.importFromUrl({ data: { title: `payload-video-streaming live stats (${provider})` }, provider, url: SAMPLE }))
  }
  for (let i = 0; i < 60 && [...docs.values()].some((d) => d.status !== 'ready'); i++) {
    await new Promise((r) => setTimeout(r, 10_000))
    for (const [provider, doc] of docs) {
      if (doc.status !== 'ready') {
        docs.set(provider, await videos.sync(doc.id))
      }
    }
  }
  log('status:', [...docs].map(([p, d]) => `${p}=${d.status}`).join(' '))

  const browser = await webkit.launch()
  for (const [provider, doc] of docs) {
    if (doc.status !== 'ready') {
      continue
    }
    const playback = await videos.getPlayback(doc, { sign: true })
    const { urls } = playback
    for (let session = 1; session <= SESSIONS; session++) {
      const page = await browser.newPage()
      if (provider === 'mux' && useMuxEmbed) {
        // hls.js + mux-embed, as monitorMuxData sets them up in examples/players/MuxDataHlsJsPlayer.tsx.
        const source = getVideoSource({ ...doc, playback })!
        await page.goto('https://example.com/')
        await page.setContent('<video muted playsinline autoplay loop style="width:640px"></video>')
        await page.addScriptTag({ path: require.resolve('hls.js/dist/hls.min.js') })
        await page.addScriptTag({ path: path.join(path.dirname(require.resolve('mux-embed')), 'mux.js') }) // the UMD build (not exported)
        const data = muxDataMetadata(source, { playerName: 'live-stats mux-embed' })
        await page.evaluate(
          ([hlsUrl, metadata]) => {
            const w = window as unknown as { Hls: any; mux: any }
            const video = document.querySelector('video')!
            const hls = new w.Hls()
            hls.loadSource(hlsUrl)
            hls.attachMedia(video)
            w.mux.monitor(video, { data: { ...metadata, player_init_time: w.mux.utils.now() }, debug: false, Hls: w.Hls, hlsjs: hls })
          },
          [source.hls, data] as const,
        )
      } else if (provider === 'cloudflare' || !urls?.iframe) {
        await page.setContent(`<video muted playsinline autoplay loop src="${urls?.hls}"></video>`)
      } else {
        const src = new URL(urls.iframe)
        for (const [key, value] of Object.entries(provider === 'mux' ? { autoplay: 'muted', loop: 'true' } : { autoplay: 'true', loop: 'true', muted: 'true' })) {
          src.searchParams.set(key, value)
        }
        // Players need a page origin (some libraries block requests without a Referer).
        await page.goto('https://example.com/')
        await page.setContent(`<iframe src="${src}" allow="autoplay; encrypted-media" style="width:640px;height:360px;border:0"></iframe>`)
      }
      await page.waitForTimeout(SESSION_MS)
      await page.goto('about:blank').catch(() => undefined) // players send their last report on unload
      await page.waitForTimeout(3000)
      await page.close()
      log(`played ${provider}, session ${session}/${SESSIONS}`)
    }
  }
  await browser.close()

  const started = Date.now()
  const pending = new Set([...docs].filter(([, d]) => d.status === 'ready').map(([p]) => p))
  while (pending.size && Date.now() - started < POLL_MINUTES * 60_000) {
    for (const provider of [...pending]) {
      try {
        const stats = await videos.stats(docs.get(provider)!.id, { range: '7d', refresh: true })
        const library = await videos.libraryStats({ provider, range: '7d', refresh: true })
        log(provider, 'video', JSON.stringify(stats.totals), 'countries', JSON.stringify(stats.countries?.slice(0, 3)), 'retention', stats.retention?.length ?? '-', '| library', JSON.stringify(library.totals))
        if ((stats.totals.views ?? 0) + (stats.totals.watchTimeSeconds ?? 0) > 0) {
          log(`✔ ${provider}: data ${Math.round((Date.now() - started) / 60_000)} min after playback ended`)
          pending.delete(provider)
        }
      } catch (err) {
        log(provider, 'stats error:', (err as Error).message)
      }
    }
    if (pending.size) {
      await new Promise((r) => setTimeout(r, 60_000))
    }
  }
  if (pending.size) {
    log(`✘ no data after ${POLL_MINUTES} min:`, [...pending].join(', '))
    process.exitCode = 1
  }
} catch (err) {
  log('failed:', err)
  process.exitCode = 1
} finally {
  for (const [provider, doc] of docs) {
    await payload
      .delete({ id: doc.id, collection: 'videos', overrideAccess: true })
      .then(() => log('deleted', provider))
      .catch((err: Error) => log('could not delete', provider, err.message))
  }
  process.exit()
}
