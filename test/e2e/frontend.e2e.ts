import { expect, test } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import { createFrontendPage, removeFrontendPage } from './frontend.shared.js'
import type { Doc } from './frontend.shared.js'
import { statusOf } from './http.js'
import { expected } from './providers.js'

const P = expected()

test.skip(
	process.env.E2E_REAL_PROVIDER === '1',
	'Uses the fake server’s HLS fixture and test controls',
)

test.describe('Video blocks and players on the frontend', () => {
	let video: Doc
	let pageId: number | string

	test.beforeAll(async ({ browser }) => {
		;({ pageId, video } = await createFrontendPage(browser))
	})

	test.afterAll(async ({ browser }) => {
		await removeFrontendPage(browser, { pageId, video })
	})

	test("layout blocks render the provider's player with the editor's settings", async ({
		page,
	}) => {
		await page.goto(`/examples/layout-blocks/${pageId}`)
		const figure = page.locator('figure[data-video-block]')
		await expect(figure.locator('figcaption')).toHaveText('Hero clip')
		const iframe = figure.locator('iframe')
		const src = new URL(defined(await iframe.getAttribute('src'), 'iframe src'))
		expect(src.pathname.endsWith(P.iframePath(video))).toBe(true)
		expect(Object.fromEntries(src.searchParams)).toEqual(P.iframeBlockParams)
		await expect(iframe).toHaveAttribute('title', 'Hero clip')
		expect(
			await figure.locator('[data-video-frame]').evaluate((el) => getComputedStyle(el).aspectRatio),
		).toBe('1 / 1')
		await expect(
			page.frameLocator('figure[data-video-block] iframe').getByTestId('fake-player'),
		).toContainText(P.playerId(video))
	})

	test('rich text renders video blocks through videoJSXConverters', async ({ page }) => {
		await page.goto(`/examples/rich-text/${pageId}`)
		await expect(page.getByText('Rich text intro')).toBeVisible()
		await expect(page.locator('figure[data-video-block] figcaption')).toHaveText('Inline clip')
		await expect(page.locator('figure[data-video-block] iframe')).toHaveAttribute(
			'src',
			new RegExp(`${P.iframePath(video)}(?:\\?|$)`, 'u'),
		)
	})

	test('a custom player (hls.js) plays the HLS source everywhere', async ({ page }) => {
		const segments: string[] = []
		page.on('request', (req) => {
			if (P.segment.test(req.url())) {
				segments.push(req.url())
			}
		})
		await page.goto(`/examples/custom-player/${pageId}`)
		// Hero video field, layout block and rich-text block all use the same player component.
		const players = page.locator('video[data-player="hls.js"]')
		await expect(players).toHaveCount(3)
		await expect(page.locator('iframe')).toHaveCount(0)
		const hero = players.first()
		await expect(hero).toHaveAttribute('poster', P.poster(video))
		// Hls.js parsed the manifests and buffered real media from the fake's fixture.
		await expect
			.poll(async () => hero.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 30_000 })
			.toBeGreaterThanOrEqual(1)
		expect(await hero.evaluate((el: HTMLVideoElement) => Math.round(el.duration))).toBe(2)
		expect(segments.some((u) => new URL(u).pathname.endsWith('/init.mp4'))).toBe(true)
		// The layout block's settings reach the player.
		const block = players.nth(1)
		expect(
			await block.evaluate((el: HTMLVideoElement) => ({ loop: el.loop, muted: el.muted })),
		).toEqual({ loop: true, muted: true })
	})

	test('logged-out visitors watch embedded videos, though the video documents are private', async ({
		page,
	}) => {
		// The dev app's videos collection is readable by admins and owners only (dev/payload.config.ts).
		expect(await statusOf(page.request.get(`/api/videos/${video.id}`))).toBe(403)
		expect(await statusOf(page.request.get(`/api/videos/${video.id}/playback`))).toBe(404)
		// The page embeds the video, so visitors who can read the page can watch it.
		await page.goto(`/examples/video/${pageId}`)
		await expect(page.locator('iframe')).toHaveAttribute(
			'src',
			new RegExp(`${P.iframePath(video)}(?:\\?|$)`, 'u'),
		)
	})
})
