import path from 'node:path'

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import { login } from './auth.js'
import { fetchJson } from './http.js'

/**
 * @description Watermark profiles (the dev app sets `watermarks: true`): editors manage them in
 * their own collection and choose one when uploading, where the provider supports watermarks
 * (Cloudflare, Mux).
 */
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const SMALL = path.join(fixtures, 'sample-2s.mp4')
const LARGE = path.join(fixtures, 'sample-4s-large.mp4')
const { VIDEO_LIVE_WATERMARK_URL, VIDEO_PROVIDER } = process.env
const provider =
	VIDEO_PROVIDER === undefined || VIDEO_PROVIDER === '' ? 'cloudflare' : VIDEO_PROVIDER
const supported = provider !== 'bunny'
const real = process.env.E2E_REAL_PROVIDER === '1'
const LOGO =
	VIDEO_LIVE_WATERMARK_URL === undefined || VIDEO_LIVE_WATERMARK_URL === ''
		? 'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png'
		: VIDEO_LIVE_WATERMARK_URL
const NAME = 'E2E logo'

interface Video {
	id: number | string
	title?: string
	watermark?: null | number | string | { id: number | string }
}
interface Watermark {
	id: number | string
	name: string
	profiles?: Record<string, { id: string }>
}

const watermarkId = (video: Video) =>
	(typeof video.watermark === 'object' ? video.watermark?.id : video.watermark) ?? null

const findVideos = async (page: Page, title: string): Promise<Video[]> => {
	const { docs } = await fetchJson<{ docs: Video[] }>(
		page.request.get(`/api/videos?where[title][equals]=${encodeURIComponent(title)}&depth=0`),
	)
	return docs
}

const findWatermark = async (page: Page): Promise<Watermark | undefined> => {
	const { docs } = await fetchJson<{ docs: Watermark[] }>(
		page.request.get(`/api/video-watermarks?where[name][equals]=${encodeURIComponent(NAME)}`),
	)
	return docs[0]
}

test.describe('Watermarks', () => {
	test.afterAll(async ({ browser }) => {
		const context = await browser.newContext()
		const page = await context.newPage()
		await login(page)
		await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
		await page.request.delete('/api/video-watermarks?where[id][exists]=true&limit=100')
		await page.close()
	})

	test('an editor creates a watermark in its collection', async ({ page }) => {
		await login(page)
		await page.goto('/admin/collections/video-watermarks/create')
		await expect(page.getByText(/burned into videos while they're encoded/u)).toBeVisible({
			timeout: 60_000,
		})
		await page.locator('input[name="name"]').fill(NAME)
		// Without an image from `media`, the editor gives a public URL.
		await page.locator('input[name="url"]').fill(LOGO)
		await page.getByRole('button', { name: 'Save' }).click()
		await expect(page.getByText(/successfully/iu).first()).toBeVisible({ timeout: 30_000 })
		const watermark = await findWatermark(page)
		expect(watermark).toBeTruthy()
		// Cloudflare keeps a profile made from it; Mux gets the settings with each upload.
		expect(Boolean(watermark?.profiles?.[provider]?.id)).toBe(provider === 'cloudflare')
	})

	test('uploads choose a watermark where the provider supports it, and the video shows it read-only', async ({
		page,
	}) => {
		await login(page)
		const watermark = await findWatermark(page)
		expect(watermark).toBeTruthy()
		await page.goto('/admin/collections/videos')
		await page.getByTestId('video-open-upload').click()
		const select = page.getByTestId('video-watermark-select')
		if (!supported) {
			await expect(page.getByTestId('video-dropzone')).toBeVisible()
			await expect(select).toHaveCount(0)
			return
		}
		await expect(select).toBeVisible({ timeout: 30_000 })
		await expect(page.getByText(/can't be changed afterwards/u)).toBeVisible()
		await expect(select.locator('option')).toHaveText(['No watermark', NAME])
		await select.selectOption({ label: NAME })
		await page.getByTestId('video-file-input').setInputFiles(SMALL)
		await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/u, { timeout: 60_000 })

		const [video] = await findVideos(page, 'sample-2s')
		expect(watermarkId(defined(video, 'video'))).toBe(defined(watermark, 'watermark').id)
		const field = page.locator('#field-watermark')
		await field.scrollIntoViewIfNeeded()
		await expect(field).toContainText(NAME, { timeout: 30_000 })
		await expect(
			page.getByText('Burned in when the video was encoded. To change it, replace the video.'),
		).toBeVisible()
	})

	test('bulk uploads apply the chosen watermark to every file', async ({ page }) => {
		test.skip(!supported, 'Bunny has no per-video watermarks')
		test.skip(real, 'Uploads two more videos to the real account')
		await login(page)
		const watermark = await findWatermark(page)
		await page.goto('/admin/collections/videos')
		await page.getByTestId('video-open-upload').click()
		await page.getByTestId('video-watermark-select').selectOption({ label: NAME })
		await page.getByTestId('video-file-input').setInputFiles([SMALL, LARGE])
		const items = page.getByTestId('video-bulk-item')
		await expect(items).toHaveCount(2)
		await expect(items.filter({ hasText: 'sample-4s-large.mp4' })).toHaveAttribute(
			'data-status',
			'done',
			{ timeout: 120_000 },
		)
		await expect(items.filter({ hasText: 'sample-2s.mp4' })).toHaveAttribute(
			'data-status',
			'done',
			{ timeout: 120_000 },
		)
		const [large] = await findVideos(page, 'sample-4s-large')
		const expectedId = defined(watermark, 'watermark').id
		expect(watermarkId(defined(large, 'video'))).toBe(expectedId)
		const small = await findVideos(page, 'sample-2s')
		expect(small.every((v) => watermarkId(v) === expectedId)).toBe(true)
	})
})
