import { expect, type Page, test } from '@playwright/test'

import { login } from './auth.js'
import { E2E_PROVIDER } from './providers.js'

const LIST = '/admin/collections/videos'
const FAKE_URL = `http://127.0.0.1:${process.env.E2E_FAKE_PORT}`
const real = process.env.E2E_REAL_PROVIDER === '1'

type Doc = { assetId: string; id: number | string }

const readyVideo = async (page: Page, title: string): Promise<Doc> => {
  const res = await page.request.post('/api/videos/import', { data: { title, url: 'https://example.com/clips/stats.mp4' } })
  expect(res.status()).toBe(201)
  const { doc } = (await res.json()) as { doc: Doc }
  await expect
    .poll(async () => ((await (await page.request.post(`/api/videos/${doc.id}/sync`)).json()) as { doc?: { status?: string } }).doc?.status, {
      intervals: [500],
      timeout: 30_000,
    })
    .toBe('ready')
  return doc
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
      const seeded = await page.request.post(`${FAKE_URL}/__fake/videos/${doc.assetId}/minutes-viewed`, { data: { country: 'DE', minutes: 3 } })
      expect(seeded.status()).toBe(200)
    }
    await page.goto(`${LIST}/${doc.id}`)
    const panel = page.getByTestId('video-stats')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await expect(panel.locator('summary')).toHaveText('Viewing stats')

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
    await expect(page.getByTestId('video-stats-countries')).toContainText(E2E_PROVIDER === 'cloudflare' ? 'Germany' : /United States|Germany/)
    if (E2E_PROVIDER !== 'cloudflare') {
      await expect(page.getByTestId('video-stats-retention').locator('tbody tr')).toHaveCount(11)
    }
    await panel.getByText('What these numbers mean').click()
    await expect(page.getByTestId('video-stats-definitions')).toContainText(E2E_PROVIDER === 'cloudflare' ? /delivered by Cloudflare/ : /Bunny's player|Mux Data/)

    // The second load of the same range comes from the cache; refresh asks the provider again.
    await page.reload()
    await expect(page.getByTestId('video-stats-fetched')).toContainText('(cached)', { timeout: 30_000 })
    await page.getByTestId('video-stats-refresh').click()
    await expect(page.getByTestId('video-stats-fetched')).not.toContainText('(cached)')

    // Ranges: switching changes the request.
    const response = page.waitForResponse((r) => r.url().includes(`/api/videos/${doc.id}/stats`) && r.url().includes('range=7d'))
    await panel.getByRole('tab', { name: 'Last 7 days' }).click()
    await response
    await expect(panel.getByRole('tab', { name: 'Last 7 days' })).toHaveAttribute('aria-selected', 'true')
    const rows = page.getByTestId('video-stats-daily').locator('tbody tr')
    await expect.poll(() => rows.count()).toBeLessThanOrEqual(7)

    // Every day, not only days with activity.
    await panel.getByRole('button', { name: 'Show every day' }).click()
    await expect(rows).toHaveCount(7)
  })

  test('hides itself from users who may not read stats', async ({ page }) => {
    const doc = await readyVideo(page, 'e2e stats access')
    // As the endpoint answers users without `access.stats`.
    await page.route(`**/api/videos/${doc.id}/stats**`, (route) =>
      route.fulfill({ body: JSON.stringify({ errors: [{ message: 'You are not allowed to perform this action.' }] }), status: 403 }),
    )
    await page.goto(`${LIST}/${doc.id}`)
    await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: 30_000 })
    await expect(page.getByTestId('video-stats')).toHaveCount(0)
  })
})
