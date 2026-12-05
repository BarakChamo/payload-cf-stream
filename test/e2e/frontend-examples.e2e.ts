import { expect, test } from '@playwright/test'

import { login } from './auth.js'
import {
	bunny,
	createFrontendPage,
	createReadyVideo,
	removeFrontendPage,
} from './frontend.shared.js'
import type { Doc } from './frontend.shared.js'
import { readJson, statusOf } from './http.js'
import { E2E_PROVIDER, expected } from './providers.js'

const P = expected()

test.skip(
	process.env.E2E_REAL_PROVIDER === '1',
	'Uses the fake server’s HLS fixture and test controls',
)

test.describe('Video blocks and players on the frontend: example pages', () => {
	let video: Doc
	let pageId: number | string

	test.beforeAll(async ({ browser }) => {
		;({ pageId, video } = await createFrontendPage(browser))
	})

	test.afterAll(async ({ browser }) => {
		await removeFrontendPage(browser, { pageId, video })
	})

	test('your own block with a video renders its own player (custom-block example)', async ({
		page,
	}) => {
		await page.goto(`/examples/custom-block/${pageId}`)
		const hero = page.locator('section[data-hero-block]')
		await expect(hero.getByRole('heading', { name: 'Your own block' })).toBeVisible()
		await expect(hero.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup')
		const background = hero.locator('video[data-player="hls.js"]')
		await expect(background).toHaveAttribute('poster', P.poster(video))
		expect(
			await background.evaluate((el: HTMLVideoElement) => ({
				controls: el.controls,
				loop: el.loop,
				muted: el.muted,
			})),
		).toEqual({
			controls: false,
			loop: true,
			muted: true,
		})
		await expect
			.poll(async () => background.evaluate((el: HTMLVideoElement) => el.readyState), {
				timeout: 30_000,
			})
			.toBeGreaterThanOrEqual(1)
		// The plugin's video block on the same page uses the same player.
		await expect(page.locator('figure[data-video-block] video[data-player="hls.js"]')).toHaveCount(
			1,
		)
	})

	test('a page per video reads the video document, so it follows the collection access (video-page example)', async ({
		page,
	}) => {
		const visitor = await page.goto(`/examples/video-page/${video.id}`)
		expect(visitor?.status()).toBe(404)
		await login(page)
		await page.goto(`/examples/video-page/${video.id}`)
		await expect(page.locator('[data-video-page] h1')).toHaveText('Frontend block video')
		await expect(page.locator('[data-video-page] iframe')).toHaveAttribute(
			'src',
			new RegExp(`${P.iframePath(video)}(?:\\?|$)`, 'u'),
		)
		await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
			'content',
			P.poster(video),
		)
	})

	test('a client-only player fetches the video by id (client-side example)', async ({ page }) => {
		await page.goto(`/examples/client-side/${video.id}`)
		// Logged out: the video document is private, so there's nothing to play.
		await expect(page.locator('[data-video-placeholder]')).toBeVisible()
		await expect(page.locator('video')).toHaveCount(0)
		await login(page)
		await page.goto(`/examples/client-side/${video.id}`)
		const player = page.locator('video[data-player="hls.js"]')
		await expect(player).toHaveAttribute('poster', P.poster(video))
		await expect
			.poll(async () => player.evaluate((el: HTMLVideoElement) => el.readyState), {
				timeout: 30_000,
			})
			.toBeGreaterThanOrEqual(1)
	})

	test('private videos play through signed URLs (signed in the browser when the server has no signing key)', async ({
		page,
	}) => {
		test.skip(bunny, 'Bunny signs per library, locally on the server (covered in test/int/bunny)')
		await login(page)
		// Signing is one setting per provider: the dev app's `<provider>-private` signs every video.
		const privateVideo = await createReadyVideo(
			page,
			'Private frontend video',
			{},
			`${E2E_PROVIDER}-private`,
		)
		const created = await page.request.post('/api/pages', {
			data: { heroVideo: privateVideo.id, title: 'Private page' },
		})
		expect(created.status()).toBe(201)
		const {
			doc: { id },
		} = await readJson<{ doc: { id: number | string } }>(created)
		try {
			// Cloudflare in the dev app has no signing key, so the server can't sign on reads: the browser asks
			// the playback endpoint. Mux signs on the server with the key the dev app got from its fake.
			const playback = P.signsInBrowser
				? page.waitForResponse((res) =>
						res.url().includes(`/api/videos/${privateVideo.id}/playback`),
					)
				: null
			await page.goto(`/examples/video/${id}`)
			await expect(page.getByRole('heading', { name: 'Private page' })).toBeVisible()
			if (playback) {
				expect(await statusOf(playback)).toBe(200)
			}
			const frame = page.locator('[data-video-frame] iframe')
			await expect(frame).toHaveAttribute('src', P.signedIframe)
			if (P.tokenReplacesId) {
				// The signed token replaces the uid
				expect(await frame.getAttribute('src')).not.toContain(privateVideo.assetId)
			}
			await expect(
				page.frameLocator('[data-video-frame] iframe').getByTestId('fake-player'),
			).toContainText(P.playerId(privateVideo))

			// The same page with a custom player: hls.js loads the signed manifest.
			const manifest = page.waitForResponse((res) => P.manifest.test(res.url()))
			await page.goto(`/examples/custom-player/${id}`)
			const res = await manifest
			expect(res.status()).toBe(200)
			expect(res.url()).not.toContain(privateVideo.assetId)
		} finally {
			await page.request.delete(`/api/pages/${id}`)
			await page.request.delete(`/api/videos/${privateVideo.id}`)
		}
	})

	test('the admin labels video blocks with the selected video', async ({ page }) => {
		await login(page)
		await page.goto(`/admin/collections/pages/${pageId}`)
		await expect(page.locator('[data-video-block-label]').first()).toContainText('Hero clip', {
			timeout: 60_000,
		})
	})
})
