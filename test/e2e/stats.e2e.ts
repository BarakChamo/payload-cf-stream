import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { login } from './auth.js'
import { fetchJson, readJson } from './http.js'
import { E2E_PROVIDER } from './providers.js'

const LIST = '/admin/collections/videos'
const FAKE_URL = `http://127.0.0.1:${process.env.E2E_FAKE_PORT}`
const real = process.env.E2E_REAL_PROVIDER === '1'

interface Doc {
	assetId: string
	id: number | string
}

const readyVideo = async (page: Page, title: string): Promise<Doc> => {
	const res = await page.request.post('/api/videos/import', {
		data: { title, url: 'https://example.com/clips/stats.mp4' },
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

/**
 * @description Scrolls down to the panel: Payload renders fields once they come into view, and it
 * sits below the editing tools.
 */
const openStats = async (page: Page) => {
	const panel = page.getByTestId('video-stats')
	await expect
		.poll(
			async () => {
				await page.mouse.wheel(0, 2000)
				return panel.count()
			},
			{ intervals: [300], timeout: 30_000 },
		)
		.toBeGreaterThan(0)
	await panel.scrollIntoViewIfNeeded()
	await expect(panel).toBeVisible()
	return panel
}

test.describe('Viewing stats panel', () => {
	test.skip(real, 'Fake providers only: real accounts have no predictable viewing data')

	test.beforeEach(async ({ page }) => {
		await login(page)
	})

	test.afterAll(async ({ browser }) => {
		const page = await browser.newPage()
		await login(page)
		await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
		await page.close()
	})

	test("shows a video's stats in tables, by range, and refreshes them", async ({ page }) => {
		const doc = await readyVideo(page, 'e2e stats')
		if (E2E_PROVIDER === 'cloudflare') {
			// Cloudflare's fake has no viewing data until it's seeded.
			const seeded = await page.request.post(
				`${FAKE_URL}/__fake/videos/${doc.assetId}/minutes-viewed`,
				{ data: { country: 'DE', minutes: 3 } },
			)
			expect(seeded.status()).toBe(200)
		}
		await page.goto(`${LIST}/${doc.id}`)
		const panel = await openStats(page)
		await expect(panel.locator(':scope > summary')).toHaveText('Viewing stats')

		const totals = page.getByTestId('video-stats-totals')
		await expect(totals).toContainText('Watch time')
		if (E2E_PROVIDER === 'cloudflare') {
			// Cloudflare reports delivered minutes only: no views.
			await expect(totals).not.toContainText('Views')
			await expect(totals).toContainText('3:00')
		} else {
			await expect(totals).toContainText('Views')
		}
		await expect(page.getByTestId('video-stats-daily').locator('tbody tr').first()).toBeVisible()
		await expect(page.getByTestId('video-stats-countries')).toContainText(
			E2E_PROVIDER === 'cloudflare' ? 'Germany' : /United States|Germany/u,
		)
		if (E2E_PROVIDER !== 'cloudflare') {
			await expect(page.getByTestId('video-stats-retention').locator('tbody tr')).toHaveCount(11)
		}
		await panel.getByText('What these numbers mean').click()
		await expect(page.getByTestId('video-stats-definitions')).toContainText(
			E2E_PROVIDER === 'cloudflare' ? /delivered by Cloudflare/u : /Bunny's player|Mux Data/u,
		)

		// The second load of the same range comes from the cache; refresh asks the provider again.
		await page.reload()
		await openStats(page)
		await expect(page.getByTestId('video-stats-fetched')).toContainText('(cached)', {
			timeout: 30_000,
		})
		await page.getByTestId('video-stats-refresh').click()
		await expect(page.getByTestId('video-stats-fetched')).not.toContainText('(cached)')

		// Ranges: switching changes the request.
		const response = page.waitForResponse(
			(r) => r.url().includes(`/api/videos/${doc.id}/stats`) && r.url().includes('range=7d'),
		)
		await panel.getByRole('tab', { name: 'Last 7 days' }).click()
		await response
		await expect(panel.getByRole('tab', { name: 'Last 7 days' })).toHaveAttribute(
			'aria-selected',
			'true',
		)
		const rows = page.getByTestId('video-stats-daily').locator('tbody tr')
		await expect.poll(async () => rows.count()).toBeLessThanOrEqual(7)

		// Every day, not only days with activity.
		await panel.getByRole('button', { name: 'Show every day' }).click()
		await expect(rows).toHaveCount(7)
	})

	test('hides itself from users who may not read stats', async ({ page }) => {
		const doc = await readyVideo(page, 'e2e stats access')
		// As the endpoint answers users without `access.stats`.
		await page.route(`**/api/videos/${doc.id}/stats**`, async (route) =>
			route.fulfill({
				body: JSON.stringify({
					errors: [{ message: 'You are not allowed to perform this action.' }],
				}),
				status: 403,
			}),
		)
		// Listen before loading: the panel may be in view (and ask) right away.
		let requested = false
		page.on('request', (r) => {
			requested ||= r.url().includes(`/api/videos/${doc.id}/stats`)
		})
		await page.goto(`${LIST}/${doc.id}`)
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: 30_000 })
		// Bring the field into view; once the request is refused, the panel goes away.
		await expect
			.poll(
				async () => {
					await page.mouse.wheel(0, 2000)
					return requested
				},
				{ intervals: [300], timeout: 30_000 },
			)
			.toBe(true)
		await expect(page.getByTestId('video-stats')).toHaveCount(0)
	})
})
