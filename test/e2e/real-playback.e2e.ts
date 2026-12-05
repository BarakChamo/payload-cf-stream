import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import { login } from './auth.js'
import { fetchJson, readJson } from './http.js'

/**
 * @description Frontend playback against a real provider account (E2E_REAL_PROVIDER=1): the example pages play
 * real media from the provider's CDN. The fake-based frontend suite (frontend.e2e.ts) covers the
 * rendering details; this one checks that real videos actually play.
 */
test.skip(
	process.env.E2E_REAL_PROVIDER !== '1',
	'Needs a real provider account (E2E_REAL_PROVIDER=1)',
)

const { VIDEO_LIVE_IMPORT_URL, VIDEO_PROVIDER } = process.env
const provider =
	VIDEO_PROVIDER === undefined || VIDEO_PROVIDER === '' ? 'cloudflare' : VIDEO_PROVIDER
const SAMPLE =
	VIDEO_LIVE_IMPORT_URL === undefined || VIDEO_LIVE_IMPORT_URL === ''
		? 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
		: VIDEO_LIVE_IMPORT_URL

/** @description Whether setup got as far as creating the document (ids are never 0 or empty). */
const wasCreated = (id: number | string | undefined): id is number | string =>
	id !== undefined && id !== 0 && id !== ''

/** @description The seconds the Bunny player example shows ("playing · 1.2s"). */
const shownSeconds = async (state: Locator): Promise<number> => {
	const text = defined(await state.textContent(), 'player state')
	return Number(/·\s*(?<seconds>[-+]?[\d.]+)/u.exec(text)?.groups?.seconds)
}

test.describe('Real playback on the frontend', () => {
	let videoId: number | string | undefined
	let pageId: number | string | undefined

	test.beforeAll(async ({ browser }) => {
		test.setTimeout(600_000)
		const page = await browser.newPage()
		await login(page)
		const res = await page.request.post('/api/videos/import', {
			data: { title: 'e2e real playback', url: SAMPLE },
		})
		expect(res.status()).toBe(201)
		const { doc: video } = await readJson<{ doc: { id: number | string } }>(res)
		videoId = video.id
		await expect
			.poll(
				async () => {
					const synced = await fetchJson<{ doc?: { status?: string } }>(
						page.request.post(`/api/videos/${video.id}/sync`),
					)
					return synced.doc?.status
				},
				{ intervals: [3000], timeout: 480_000 },
			)
			.toBe('ready')
		const created = await page.request.post('/api/pages', {
			data: {
				heroVideo: video.id,
				layout: [{ blockType: 'video', caption: 'Real clip', video: video.id }],
				title: 'Real playback page',
			},
		})
		expect(created.status()).toBe(201)
		const { doc } = await readJson<{ doc: { id: number | string } }>(created)
		pageId = doc.id
		await page.close()
	})

	test.afterAll(async ({ browser }) => {
		const page = await browser.newPage()
		await login(page)
		if (wasCreated(pageId)) {
			await page.request.delete(`/api/pages/${pageId}`)
		}
		if (wasCreated(videoId)) {
			await page.request.delete(`/api/videos/${videoId}`)
		}
		await page.close()
	})

	test('hls.js loads the real HLS stream', async ({ page }) => {
		// Hls.js fetches playlists and media with XHR/fetch. Playwright's Chromium has no H.264 decoder,
		// so the check is that real playlists and media segments arrive, not that frames decode.
		const loaded: { playlist: boolean; status: number; url: string }[] = []
		page.on('response', (res) => {
			if (
				['fetch', 'xhr'].includes(res.request().resourceType()) &&
				new URL(res.url()).hostname !== 'localhost'
			) {
				loaded.push({
					playlist: /mpegurl/iu.test(res.headers()['content-type'] ?? ''),
					status: res.status(),
					url: res.url(),
				})
			}
		})
		await page.goto(`/examples/custom-player/${pageId}`)
		const hero = page.locator('video[data-player="hls.js"]').first()
		await expect
			.poll(() => loaded.some((r) => r.playlist && r.status === 200), { timeout: 60_000 })
			.toBe(true)
		await expect
			.poll(() => loaded.some((r) => !r.playlist && r.status >= 200 && r.status < 300), {
				timeout: 60_000,
			})
			.toBe(true)
		expect(loaded.filter((r) => r.status >= 400)).toEqual([])
		// The poster loads from the provider's CDN too (in the browser, with the page's Referer).
		const poster = defined(await hero.getAttribute('poster'), 'poster')
		const posterWidth = await page.evaluate(
			async (src) =>
				new Promise<number>((resolve) => {
					const img = new Image()
					img.addEventListener('load', () => {
						resolve(img.naturalWidth)
					})
					img.addEventListener('error', () => {
						resolve(0)
					})
					img.src = src
				}),
			poster,
		)
		expect(posterWidth).toBeGreaterThan(0)
	})

	test("the default player is the provider's iframe", async ({ page }) => {
		await page.goto(`/examples/layout-blocks/${pageId}`)
		const iframe = page.locator('figure[data-video-block] iframe')
		await expect(iframe).toHaveAttribute('title', 'Real clip')
		// The provider's player loads and renders a <video> (Playwright locators pierce shadow DOM).
		await expect(
			page.frameLocator('figure[data-video-block] iframe').locator('video').first(),
		).toBeAttached({ timeout: 60_000 })
	})

	test("Bunny's player is controlled from the page with player.js", async ({ page }) => {
		test.skip(provider !== 'bunny', "Bunny's player only")
		await page.goto(`/examples/bunny-player/${pageId}`)
		const state = page.getByTestId('bunny-player-state')
		await expect(state).toHaveAttribute('data-player-state', 'ready', { timeout: 60_000 })
		await page.getByRole('button', { name: 'Play' }).click()
		await expect(state).toHaveAttribute('data-player-state', 'playing', { timeout: 30_000 })
		await expect
			.poll(async () => shownSeconds(state), {
				timeout: 30_000,
			})
			.toBeGreaterThan(0.5)
		await page.getByRole('button', { name: 'Jump to 0:05' }).click()
		await expect
			.poll(async () => shownSeconds(state), {
				timeout: 30_000,
			})
			.toBeGreaterThanOrEqual(5)
		await page.getByRole('button', { name: 'Pause' }).click()
		await expect(state).toHaveAttribute('data-player-state', 'paused', { timeout: 30_000 })
	})
})
