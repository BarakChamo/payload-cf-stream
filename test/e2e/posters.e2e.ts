import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import { login } from './auth.js'
import { fetchJson, readJson, statusOf } from './http.js'
import { E2E_PROVIDER } from './providers.js'

/**
 * @description The admin's poster picker (frames, animated clips, Bunny's generated thumbnails, images) and what
 * visitors get on the site: the poster, and seek previews in a third-party player.
 */
test.skip(process.env.E2E_REAL_PROVIDER === '1', "Uses the fake server's HLS fixture")

const bunny = E2E_PROVIDER === 'bunny'
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
	'base64',
)

interface Doc {
	id: number | string
	playback?: { urls: { animated?: string; poster: string; storyboard?: string; thumbnail: string } }
	poster?: Record<string, unknown>
	thumbnailTime?: number
}

const createReadyVideo = async (page: Page, title: string): Promise<Doc> => {
	const res = await page.request.post('/api/videos/import', {
		data: { title, url: 'https://example.com/clips/poster.mp4' },
	})
	expect(res.status()).toBe(201)
	const { doc } = await readJson<{ doc: Doc }>(res)
	await expect
		.poll(
			async () => {
				const synced = await fetchJson<{ doc?: { status?: string } }>(
					page.request.post(`/api/videos/${doc.id}/sync`),
				)
				return synced.doc?.status
			},
			{
				intervals: [500],
				timeout: 30_000,
			},
		)
		.toBe('ready')
	return doc
}

const getDoc = async (page: Page, id: number | string) =>
	fetchJson<Doc>(page.request.get(`/api/videos/${id}`))

/** @description The video's playback URLs, which every ready video has. */
const urlsOf = (doc: Doc) => defined(doc.playback, 'playback').urls

/**
 * @description What the seek preview shows per provider. Cloudflare: a generated track of frame
 * thumbnails; Mux: tiles of its own sprite; Bunny: tiles of its seek sprites.
 */
const seekPreview = (): RegExp => {
	if (E2E_PROVIDER === 'mux') {
		return /storyboard\.jpg/u
	}
	return bunny ? /\/seek\/_0\.jpg/u : /thumbnail\.jpg\?time=/u
}

const save = async (page: Page) => {
	await page.getByRole('button', { name: 'Save' }).click()
	await expect(page.getByText(/updated successfully/iu).first()).toBeVisible({ timeout: 30_000 })
}

/** @description Scrubs the picker's preview to `seconds` once it has loaded. */
const scrubTo = async (page: Page, seconds: number) => {
	const video = page.getByTestId('poster-video')
	await expect
		.poll(async () => video.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 30_000 })
		.toBeGreaterThanOrEqual(1)
	await video.evaluate((el: HTMLVideoElement, s) => (el.currentTime = s), seconds)
	await expect(page.getByTestId('poster-current-time')).toHaveText(
		`0:0${Math.floor(seconds)}.${Math.round((seconds % 1) * 10)}`,
	)
}

test.describe('Posters and seek previews', () => {
	let video: Doc

	test.beforeEach(async ({ page }) => {
		await login(page)
		video = await createReadyVideo(page, `Poster video ${Date.now()}`)
		await page.goto(`/admin/collections/videos/${video.id}`)
		await expect(page.getByTestId('poster-picker')).toBeVisible({ timeout: 60_000 })
	})

	test.afterEach(async ({ page }) => {
		await page.request.delete(`/api/videos/${video.id}`)
	})

	test('picks a frame by scrubbing the video', async ({ page }) => {
		test.skip(bunny, 'Bunny posters are chosen from its generated thumbnails')
		await page.getByTestId('poster-mode-frame').click()
		await scrubTo(page, 1)
		await page.getByTestId('poster-use-frame').click()
		await expect(page.locator('input[name="thumbnailTime"]')).toHaveValue('1')
		await save(page)
		const saved = await getDoc(page, video.id)
		expect(saved.thumbnailTime).toBe(1)
	})

	test('sets an animated clip and shows it as the poster', async ({ page }) => {
		test.skip(bunny, 'Bunny has a fixed animated preview (next test)')
		await page.getByTestId('poster-mode-animated').click()
		await scrubTo(page, 0.5)
		await page.getByTestId('poster-clip-start').click()
		await page.locator('input[name="poster.clipDuration"]').fill('2')
		await page.getByTestId('poster-clip-preview').click()
		await save(page)
		const doc = await getDoc(page, video.id)
		expect(doc.poster).toMatchObject({ clipDuration: 2, clipStart: 0.5, mode: 'animated' })
		const poster = new URL(urlsOf(doc).poster)
		expect(poster.pathname).toMatch(
			E2E_PROVIDER === 'mux' ? /animated\.webp$/u : /thumbnail\.gif$/u,
		)
		await expect(page.getByTestId('poster-current')).toHaveAttribute('src', urlsOf(doc).poster)
	})

	test("chooses one of Bunny's thumbnails, or its animated preview", async ({ page }) => {
		test.skip(!bunny, 'Only Bunny offers generated thumbnails instead of frames by time')
		await page.getByTestId('poster-mode-frame').click()
		await page.getByTestId('poster-choice-3').click()
		await expect(page.getByTestId('poster-choice-3')).toHaveAttribute('aria-pressed', 'true')
		await save(page)
		let doc = await getDoc(page, video.id)
		expect(doc.poster).toMatchObject({ choice: 3 })
		// Bunny copies the chosen thumbnail to a new, uniquely named file.
		expect(urlsOf(doc).thumbnail).toMatch(/thumbnail_[0-9a-f]{8}\.jpg$/u)

		await page.getByTestId('poster-mode-animated').click()
		await save(page)
		doc = await getDoc(page, video.id)
		expect(urlsOf(doc).poster).toMatch(/preview\.webp$/u)
	})

	test('uses an image from the media collection, on the site too', async ({ page, browser }) => {
		const upload = await page.request.post('/api/media', {
			multipart: {
				_payload: JSON.stringify({ alt: 'Poster' }),
				file: { buffer: PNG, mimeType: 'image/png', name: 'poster.png' },
			},
		})
		expect(upload.status()).toBe(201)
		const { doc: media } = await readJson<{ doc: { id: number | string; url: string } }>(upload)
		expect(
			await statusOf(
				page.request.patch(`/api/videos/${video.id}`, {
					data: { poster: { image: media.id, mode: 'image' } },
				}),
			),
		).toBe(200)
		const doc = await getDoc(page, video.id)
		expect(urlsOf(doc).poster).toMatch(/\/api\/media\/file\/poster.*\.png$/u)

		await page.reload()
		await expect(page.getByTestId('poster-current')).toHaveAttribute('src', urlsOf(doc).poster)

		// Visitors see it in any player: here the hls.js example on a public page.
		const created = await page.request.post('/api/pages', {
			data: { heroVideo: video.id, title: 'Poster page' },
		})
		const {
			doc: { id: pageId },
		} = await readJson<{ doc: { id: number | string } }>(created)
		const visitor = await browser.newPage()
		await visitor.goto(`/examples/custom-player/${pageId}`, { waitUntil: 'domcontentloaded' })
		await expect(visitor.locator('video[data-player="hls.js"]').first()).toHaveAttribute(
			'poster',
			urlsOf(doc).poster,
		)
		await visitor.close()
		await page.request.delete(`/api/pages/${pageId}`)
	})

	test('shows seek previews in a third-party player (hls.js with a storyboard seek bar)', async ({
		page,
		browser,
	}) => {
		const created = await page.request.post('/api/pages', {
			data: { heroVideo: video.id, title: 'Storyboard page' },
		})
		const {
			doc: { id: pageId },
		} = await readJson<{ doc: { id: number | string } }>(created)
		const visitor = await browser.newPage()
		try {
			await visitor.goto(`/examples/custom-player/${pageId}`, { waitUntil: 'domcontentloaded' })
			const player = visitor.locator('video[data-player="hls.js"]').first()
			await expect
				.poll(async () => player.evaluate((el: HTMLVideoElement) => el.duration || 0), {
					timeout: 30_000,
				})
				.toBeGreaterThan(0)
			const bar = visitor.getByTestId('storyboard-seekbar').first()
			const box = defined(await bar.boundingBox(), 'seek bar box')
			await visitor.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2)
			const preview = visitor.getByTestId('storyboard-preview')
			await expect(preview).toBeVisible()
			const background = await preview.evaluate((el) => getComputedStyle(el).backgroundImage)
			// Cloudflare: a generated track of frame thumbnails; Mux: tiles of its own sprite; Bunny: tiles of its seek sprites.
			expect(background).toMatch(seekPreview())
			// Clicking jumps there.
			await bar.click({ position: { x: box.width * 0.5, y: box.height / 2 } })
			await expect
				.poll(async () =>
					player.evaluate((el: HTMLVideoElement) => Math.round(el.currentTime * 10) / 10),
				)
				.toBeGreaterThan(0)
		} finally {
			await visitor.close()
			await page.request.delete(`/api/pages/${pageId}`)
		}
	})
})
