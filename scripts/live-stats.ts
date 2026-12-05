import { mkdtemp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * @description Live check of viewing stats through the plugin, against the real accounts in .env:
 * imports a short sample to each provider, plays it in WebKit (three sessions, each in the
 * provider's own player; Cloudflare counts any player, so it plays the HLS URL), then polls
 * `getVideo(payload).stats()` until numbers appear (up to 30 minutes). The documents and provider
 * videos are deleted afterwards.
 *
 * Usage: npm run live:stats [-- cloudflare mux bunny] [--mux-embed] `--mux-embed` plays Mux videos
 * with hls.js and `mux-embed` (started by `monitorMuxData`, with the environment key from
 * MUX_DATA_ENV_KEY if set) instead of the Mux Player iframe. Needs Playwright's WebKit (`npx
 * playwright install webkit`): unlike Playwright's Chromium, it plays H.264.
 */
import { webkit } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { getPayload } from 'payload'

import type { muxDataMetadata as MuxDataMetadata } from '../src/frontend/muxData.js'
import type { getVideoSource as GetVideoSource } from '../src/frontend/source.js'
import type { getVideo as GetVideo } from '../src/index.js'
import { defined } from '../test/helpers/defined.js'
import '../test/helpers/env.js'
// When VIDEO_LIVE_DNS_OVER_HTTPS=true
import '../test/helpers/dns-over-https.js'

const require = createRequire(import.meta.url)

const SAMPLE =
	'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
const SESSIONS = 3
const SESSION_MS = 35_000
const POLL_MINUTES = 30

type Videos = ReturnType<typeof GetVideo>
type Doc = Awaited<ReturnType<Videos['importFromUrl']>>
type Playback = Awaited<ReturnType<Videos['getPlayback']>>

/** @description What the playback helpers need from the modules loaded after the env is set. */
interface Context {
	getVideoSource: typeof GetVideoSource
	muxDataMetadata: typeof MuxDataMetadata
	useMuxEmbed: boolean
	videos: Videos
}

/** @description The page globals the hls.js and mux-embed UMD builds install. */
interface PlayerGlobals {
	Hls: new () => {
		attachMedia: (media: HTMLMediaElement) => void
		loadSource: (url: string) => void
	}
	mux: {
		monitor: (video: HTMLVideoElement, options: Record<string, unknown>) => void
		utils: { now: () => number }
	}
}

const log = (...args: unknown[]) => {
	console.log(new Date().toISOString().slice(11, 19), ...args)
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** @description Imports the sample to every provider and syncs until ready (up to 10 minutes). */
const importSamples = async (videos: Videos, providers: string[], docs: Map<string, Doc>) => {
	for (const provider of providers) {
		docs.set(
			provider,
			await videos.importFromUrl({
				data: { title: `payload-video-streaming live stats (${provider})` },
				provider,
				url: SAMPLE,
			}),
		)
	}
	for (let i = 0; i < 60 && [...docs.values()].some((d) => d.status !== 'ready'); i += 1) {
		await sleep(10_000)
		for (const [provider, doc] of docs) {
			if (doc.status !== 'ready') {
				docs.set(provider, await videos.sync(doc.id))
			}
		}
	}
	log('status:', [...docs].map(([p, d]) => `${p}=${d.status}`).join(' '))
}

/**
 * @description Hls.js + mux-embed, as monitorMuxData sets them up in
 * examples/players/MuxDataHlsJsPlayer.tsx.
 */
const loadMuxEmbed = async (page: Page, ctx: Context, doc: Doc, playback: Playback) => {
	const source = defined(ctx.getVideoSource({ ...doc, playback }), 'video source')
	await page.goto('https://example.com/')
	await page.setContent('<video muted playsinline autoplay loop style="width:640px"></video>')
	await page.addScriptTag({ path: require.resolve('hls.js/dist/hls.min.js') })
	// The UMD build (not exported)
	const muxEmbedDir = path.dirname(require.resolve('mux-embed'))
	await page.addScriptTag({ path: path.join(muxEmbedDir, 'mux.js') })
	const data = ctx.muxDataMetadata(source, { playerName: 'live-stats mux-embed' })
	await page.evaluate(
		([hlsUrl, metadata]) => {
			// oxlint-disable-next-line unicorn/consistent-function-scoping -- must live inside the callback: Playwright serializes only this function into the page
			const hasPlayers = (scope: object): scope is PlayerGlobals => 'Hls' in scope && 'mux' in scope
			const w: object = globalThis
			if (!hasPlayers(w)) {
				throw new Error('hls.js and mux-embed did not load')
			}
			const video = document.querySelector('video')
			if (video === null) {
				throw new Error('No <video> element on the page')
			}
			const hls = new w.Hls()
			hls.loadSource(hlsUrl)
			hls.attachMedia(video)
			w.mux.monitor(video, {
				data: { ...metadata, player_init_time: w.mux.utils.now() },
				debug: false,
				Hls: w.Hls,
				hlsjs: hls,
			})
		},
		[source.hls, data] as const,
	)
}

/** @description The provider's own player in an iframe. */
const loadIframe = async (page: Page, provider: string, iframe: string) => {
	const src = new URL(iframe)
	const params: Record<string, string> =
		provider === 'mux'
			? { autoplay: 'muted', loop: 'true' }
			: { autoplay: 'true', loop: 'true', muted: 'true' }
	for (const [key, value] of Object.entries(params)) {
		src.searchParams.set(key, value)
	}
	// Players need a page origin (some libraries block requests without a Referer).
	await page.goto('https://example.com/')
	await page.setContent(
		`<iframe src="${src.href}" allow="autoplay; encrypted-media" style="width:640px;height:360px;border:0"></iframe>`,
	)
}

/** @description Plays one provider's video for SESSIONS sessions. */
const playSessions = async (browser: Browser, ctx: Context, provider: string, doc: Doc) => {
	const playback = await ctx.videos.getPlayback(doc, { sign: true })
	const { urls } = playback
	for (let session = 1; session <= SESSIONS; session += 1) {
		const page = await browser.newPage()
		if (provider === 'mux' && ctx.useMuxEmbed) {
			await loadMuxEmbed(page, ctx, doc, playback)
		} else if (provider === 'cloudflare' || urls?.iframe === undefined || urls.iframe === '') {
			await page.setContent(`<video muted playsinline autoplay loop src="${urls?.hls}"></video>`)
		} else {
			await loadIframe(page, provider, urls.iframe)
		}
		await page.waitForTimeout(SESSION_MS)
		// Players send their last report on unload
		await page.goto('about:blank').catch(() => {
			// The page may already be gone; the report is best effort
		})
		await page.waitForTimeout(3000)
		await page.close()
		log(`played ${provider}, session ${session}/${SESSIONS}`)
	}
}

/** @description Polls one provider's stats; true once numbers have appeared. */
const hasStats = async (videos: Videos, provider: string, doc: Doc, started: number) => {
	try {
		const stats = await videos.stats(doc.id, { range: '7d', refresh: true })
		const library = await videos.libraryStats({ provider, range: '7d', refresh: true })
		log(
			provider,
			'video',
			JSON.stringify(stats.totals),
			'countries',
			JSON.stringify(stats.countries?.slice(0, 3)),
			'retention',
			stats.retention?.length ?? '-',
			'| library',
			JSON.stringify(library.totals),
		)
		if ((stats.totals.views ?? 0) + (stats.totals.watchTimeSeconds ?? 0) > 0) {
			log(
				`✔ ${provider}: data ${Math.round((Date.now() - started) / 60_000)} min after playback ended`,
			)
			return true
		}
	} catch (error) {
		log(provider, 'stats error:', errorMessage(error))
	}
	return false
}

/** @description Polls until every played video has stats; the providers still without any. */
const pollStats = async (videos: Videos, docs: Map<string, Doc>) => {
	const started = Date.now()
	const pending = new Set([...docs].filter(([, d]) => d.status === 'ready').map(([p]) => p))
	while (pending.size > 0 && Date.now() - started < POLL_MINUTES * 60_000) {
		for (const provider of pending) {
			if (await hasStats(videos, provider, defined(docs.get(provider), provider), started)) {
				pending.delete(provider)
			}
		}
		if (pending.size > 0) {
			await sleep(60_000)
		}
	}
	return pending
}

const main = async () => {
	const tempDir = await mkdtemp(path.join(tmpdir(), 'pvs-live-stats-'))
	process.env.DEV_DB_FILE = path.join(tempDir, 'live.db')
	process.env.DEV_AUTOLOGIN = '0'

	// Loaded after the env above is set: the dev config reads it on import.
	const { default: config } = await import('../dev/payload.config.js')
	const { getVideo } = await import('../src/index.js')
	const { getVideoSource } = await import('../src/frontend/source.js')
	const { muxDataMetadata } = await import('../src/frontend/muxData.js')

	const payload = await getPayload({ config })
	const videos = getVideo(payload)
	const ctx: Context = {
		getVideoSource,
		muxDataMetadata,
		useMuxEmbed: process.argv.includes('--mux-embed'),
		videos,
	}
	const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
	const providers = videos.providers.all
		.map((p) => p.id)
		.filter((id) => (wanted.length > 0 ? wanted.includes(id) : true))
	log('providers:', providers.join(', ') || '(none configured)')

	const docs = new Map<string, Doc>()
	try {
		await importSamples(videos, providers, docs)

		const browser = await webkit.launch()
		for (const [provider, doc] of docs) {
			if (doc.status === 'ready') {
				await playSessions(browser, ctx, provider, doc)
			}
		}
		await browser.close()

		const pending = await pollStats(videos, docs)
		if (pending.size > 0) {
			log(`✘ no data after ${POLL_MINUTES} min:`, [...pending].join(', '))
			process.exitCode = 1
		}
	} catch (error) {
		log('failed:', error)
		process.exitCode = 1
	} finally {
		for (const [provider, doc] of docs) {
			await payload
				.delete({ id: doc.id, collection: 'videos', overrideAccess: true })
				.then(() => {
					log('deleted', provider)
				})
				.catch((error: unknown) => {
					log('could not delete', provider, errorMessage(error))
				})
		}
		process.exit()
	}
}

main().catch((error: unknown) => {
	log('failed:', error)
	process.exit(1)
})
