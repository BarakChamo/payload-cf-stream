import { expect, type Page, test } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { login } from './auth.js'
import { E2E_PROVIDER } from './providers.js'

const DUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/sample-dub.m4a')
const LIST = '/admin/collections/videos'
const real = process.env.E2E_REAL_PROVIDER === '1'
/** Cloudflare: no language, a default can be chosen. Mux: needs a language, the video's audio stays the default. Bunny: none. */
const supported = E2E_PROVIDER !== 'bunny'
const setsDefault = E2E_PROVIDER === 'cloudflare'

type Doc = { id: number | string }

const openReadyVideo = async (page: Page, title: string): Promise<Doc> => {
  const res = await page.request.post('/api/videos/import', { data: { title, url: 'https://example.com/clips/audio.mp4' } })
  expect(res.status()).toBe(201)
  const { doc } = (await res.json()) as { doc: Doc }
  await page.goto(`${LIST}/${doc.id}`)
  await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: 30_000 })
  return doc
}

/** Scrolls down to the panel: Payload renders fields once they come into view, and it sits below the video and poster. */
const openPanel = async (page: Page) => {
  const panel = page.getByTestId('video-audio-tracks')
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, 1500)
        return panel.count()
      },
      { intervals: [300], timeout: 30_000 },
    )
    .toBeGreaterThan(0)
  await panel.scrollIntoViewIfNeeded()
  await expect(panel).toBeVisible()
  return panel
}

test.describe('Audio tracks panel', () => {
  test.skip(real, 'Fake providers only: the live suite covers real accounts')

  test.beforeEach(async ({ page }) => {
    await login(page)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await login(page)
    await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
    await page.close()
  })

  test('adds a track from a URL and an uploaded file, renames it, sets the default and deletes it', async ({ page }) => {
    test.skip(!supported, 'Bunny has no per-video audio tracks')
    await openReadyVideo(page, 'e2e audio')
    const panel = await openPanel(page)
    await expect(panel.getByText('No extra audio tracks yet.', { exact: false })).toBeVisible()
    const row = (label: string) => panel.locator(`li[data-track="${label}"]`)

    // From a URL. Mux needs a language; Cloudflare takes one but ignores it.
    await panel.getByTestId('video-audio-label').fill('Español')
    await panel.getByTestId('video-audio-language').fill('es')
    await panel.getByTestId('video-audio-url').fill('https://example.com/dubs/es.m4a')
    await panel.getByTestId('video-audio-add').click()
    await expect(row('Español')).toBeVisible()
    // Processing, then ready once the (fake) provider has "downloaded" it: the panel polls.
    await expect(row('Español')).toContainText(/ready/i, { timeout: 30_000 })
    await expect(panel.getByTestId('video-audio-label')).toHaveValue('')

    // From a file uploaded to the media collection (`audioTracks.sourceCollection`).
    await panel.getByTestId('video-audio-label').fill('Français')
    await panel.getByTestId('video-audio-language').fill('fr')
    await panel.getByTestId('video-audio-file').setInputFiles(DUB)
    await expect(row('Français')).toContainText(/ready/i, { timeout: 30_000 })

    // Rename.
    // Rename: the name field takes the track's name, and Save replaces the add buttons.
    await row('Français').getByRole('button', { name: 'Rename' }).click()
    await expect(panel.getByTestId('video-audio-label')).toHaveValue('Français')
    await panel.getByTestId('video-audio-label').fill('Français (FR)')
    await panel.getByRole('button', { name: 'Save' }).click()
    await expect(row('Français (FR)')).toBeVisible()
    await expect(panel.getByTestId('video-audio-add')).toBeVisible()

    if (setsDefault) {
      await row('Español').getByRole('button', { name: 'Make default' }).click()
      await expect(row('Español')).toContainText('Default')
      // Cloudflare keeps a default track until another one takes over: no Delete until then.
      await expect(row('Español').getByRole('button', { name: 'Delete' })).toHaveCount(0)
      await expect(panel.getByText('keeps the default track', { exact: false })).toBeVisible()
      await row('Français (FR)').getByRole('button', { name: 'Make default' }).click()
      await expect(row('Français (FR)')).toContainText('Default')
      await expect(row('Español')).not.toContainText('Default')
    } else {
      await expect(row('Español').getByRole('button', { name: 'Make default' })).toHaveCount(0)
    }

    await row('Español').getByRole('button', { name: 'Delete' }).click()
    await expect(row('Español')).toHaveCount(0)
    if (setsDefault) {
      // The last (default) track stays: Cloudflare can't hand the default back to the video's own audio.
      await expect(row('Français (FR)').getByRole('button', { name: 'Delete' })).toHaveCount(0)
    } else {
      await row('Français (FR)').getByRole('button', { name: 'Delete' }).click()
      await expect(panel.getByText('No extra audio tracks yet.', { exact: false })).toBeVisible()
    }
  })

  test('is not shown for providers without audio tracks', async ({ page }) => {
    test.skip(supported, 'Only Bunny lacks audio tracks')
    await openReadyVideo(page, 'e2e no audio')
    await page.mouse.wheel(0, 3000)
    await expect(page.getByTestId('video-captions')).toBeVisible()
    await expect(page.getByTestId('video-audio-tracks')).toHaveCount(0)
  })
})
