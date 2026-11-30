import { expect, type Page, test } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const SMALL = path.join(fixtures, 'sample-2s.mp4')
const LARGE = path.join(fixtures, 'sample-4s-large.mp4') // > 1MB → resumable (tus) upload
const VTT = path.join(fixtures, 'sample.en.vtt')
const LIST = '/admin/collections/cf-stream-videos'
const real = process.env.E2E_REAL_CLOUDFLARE === '1'
const READY_TIMEOUT = real ? 480_000 : 30_000

const login = async (page: Page) => {
  await page.goto('/admin')
  // Dev config auto-logs in; fall back to the form if disabled.
  const email = page.locator('input[name="email"]')
  if (await email.isVisible({ timeout: 3000 }).catch(() => false)) {
    await email.fill('dev@payloadcms.com')
    await page.locator('input[name="password"]').fill('test')
    await page.locator('button[type="submit"]').click()
  }
  await expect(page).not.toHaveURL(/login/, { timeout: 60_000 })
}

const uploadFrom = async (page: Page, file: string) => {
  await page.getByTestId('cf-stream-file-input').setInputFiles(file)
  await expect(page).toHaveURL(/\/collections\/cf-stream-videos\/[^/]+$/, { timeout: 120_000 })
  await expect(page.getByTestId('cf-stream-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
}

test.describe('Cloudflare Stream admin UI', () => {
  test.beforeEach(async ({ page }) => {
    await login(page)
  })

  // Delete every video doc created by the run; the plugin's afterDelete hook removes them from Cloudflare.
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await login(page)
    const res = await page.request.delete('/api/cf-stream-videos?where[id][exists]=true&limit=100')
    expect(res.status()).toBeLessThan(500)
    await page.close()
  })

  test('upload from the list view, watch it process, add captions and downloads, then delete', async ({ page }) => {
    await page.goto(LIST)
    await expect(page.getByTestId('cf-stream-list-uploader')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('cf-stream-open-upload').click()
    await uploadFrom(page, SMALL)

    // Player preview
    const player = page.getByTestId('cf-stream-player')
    await expect(player).toBeVisible()
    if (!real) {
      await expect(page.frameLocator('[data-testid="cf-stream-player"]').getByTestId('fake-player')).toBeVisible()
    }

    // Sidebar fields were synced into the form
    await expect(page.locator('input[name="streamUID"], #field-streamUID').first()).toHaveValue(/^[a-f0-9]{32}$/)

    // Captions
    const captions = page.getByTestId('cf-stream-captions')
    await captions.getByTestId('cf-stream-caption-language').fill('en')
    await captions.getByTestId('cf-stream-caption-file').setInputFiles(VTT)
    await expect(captions.locator('code', { hasText: /^en$/ })).toBeVisible({ timeout: 30_000 })

    // Downloads
    const downloads = page.getByTestId('cf-stream-downloads')
    await downloads.getByTestId('cf-stream-enable-default').click()
    await expect(downloads.getByTestId('cf-stream-download-default')).toBeVisible()
    if (!real) {
      await expect(downloads.getByTestId('cf-stream-download-default')).toHaveText(/ready/, { timeout: 15_000 })
    }

    // The list shows a thumbnail for ready videos
    const docUrl = page.url()
    await page.goto(LIST)
    await expect(page.locator('img[src*="thumbnail.jpg"]').first()).toBeVisible({ timeout: 30_000 })

    // Delete (via the REST API with the browser session – Payload's delete UI differs between v3 and v4;
    // the Cloudflare clean-up hook itself is covered by the integration suite).
    const id = docUrl.split('/').pop()!
    const res = await page.request.delete(`/api/cf-stream-videos/${id}`)
    expect(res.status()).toBe(200)
    await page.goto(LIST)
    await expect(page.getByRole('link', { name: 'sample-2s' })).toHaveCount(0)
  })

  test('resumable (tus) upload from the create view', async ({ page }) => {
    await page.goto(`${LIST}/create`)
    await expect(page.getByTestId('cf-stream-dropzone')).toBeVisible({ timeout: 60_000 })
    await uploadFrom(page, LARGE)
    await expect(page.getByTestId('cf-stream-player')).toBeVisible()
  })

  test('import from URL', async ({ page }) => {
    // Real Cloudflare needs an origin that supports HEAD/range requests.
    const url = real
      ? 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
      : 'https://example.com/clips/imported-clip.mp4'
    await page.goto(LIST)
    await page.getByTestId('cf-stream-open-import').click()
    await page.getByTestId('cf-stream-import-url').fill(url)
    await page.getByTestId('cf-stream-import-submit').click()
    await expect(page).toHaveURL(/\/collections\/cf-stream-videos\/[^/]+$/, { timeout: 60_000 })
    await expect(page.getByTestId('cf-stream-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
    await expect(page.locator('input[name="title"], #field-title').first()).toHaveValue(
      real ? 'Big_Buck_Bunny_360_10s_1MB' : 'imported-clip',
    )
  })

  test('posts can reference a video', async ({ page }) => {
    await page.goto('/admin/collections/posts/create')
    await expect(page.locator('#field-video, [id*="field-video"]').first()).toBeVisible({ timeout: 60_000 })
  })
})
