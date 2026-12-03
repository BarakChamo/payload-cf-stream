import { expect, type Page, test } from '@playwright/test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { E2E_PROVIDER, expected } from './providers.js'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const SMALL = path.join(fixtures, 'sample-2s.mp4')
const LARGE = path.join(fixtures, 'sample-4s-large.mp4') // > 1MB → resumable upload (tus, or several Mux chunks)
const VTT = path.join(fixtures, 'sample.en.vtt')
const LIST = '/admin/collections/videos'
const real = process.env.E2E_REAL_PROVIDER === '1'
const provider = E2E_PROVIDER
const P = expected()
const READY_TIMEOUT = real ? 480_000 : 30_000
/** Bunny manages downloads and signing per library, names AI caption tracks `<lang>-auto` and has no DASH. */
const bunny = provider === 'bunny'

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

const FAKE_URL = `http://127.0.0.1:${process.env.E2E_FAKE_PORT}`
const IMPORT_URL = real
  ? 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
  : 'https://example.com/clips/imported-clip.mp4'

type Doc = { id: number | string; replacedAssetId?: null | string; assetId: string; playbackId?: null | string; title: string }

/** Creates a video through the REST API (browser session) and opens it once it's ready. */
const openReadyVideo = async (page: Page, title: string): Promise<Doc> => {
  const res = await page.request.post('/api/videos/import', { data: { title, url: IMPORT_URL } })
  expect(res.status()).toBe(201)
  const { doc } = (await res.json()) as { doc: Doc }
  await page.goto(`${LIST}/${doc.id}`)
  await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
  return doc
}

const getDoc = async (page: Page, id: number | string): Promise<Doc & Record<string, unknown>> =>
  (await (await page.request.get(`/api/videos/${id}`)).json()) as Doc & Record<string, unknown>

/** Holds the requests carrying file data to the (fake) provider until released, so upload controls can be exercised. */
const holdUploads = async (page: Page) => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route(P.uploadRequests.url, async (route) => {
    if (route.request().method() === P.uploadRequests.method) {
      await gate
    }
    await route.continue().catch(() => undefined) // the browser may have aborted it meanwhile
  })
  return release
}

const uploadFrom = async (page: Page, file: string) => {
  await page.getByTestId('video-file-input').setInputFiles(file)
  await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/, { timeout: 120_000 })
  await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
}

test.describe('Video admin UI', () => {
  test.beforeEach(async ({ page }) => {
    await login(page)
  })

  // Delete every video doc created by the run; the plugin's afterDelete hook removes them at the provider.
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await login(page)
    const res = await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
    expect(res.status()).toBeLessThan(500)
    await page.close()
  })

  test('upload from the list view, watch it process, add captions and downloads, then delete', async ({ page }) => {
    await page.goto(LIST)
    await expect(page.getByTestId('video-list-uploader')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('video-open-upload').click()
    await uploadFrom(page, SMALL)

    // Player preview
    const player = page.getByTestId('video-player')
    await expect(player).toBeVisible()
    if (!real) {
      await expect(page.frameLocator('[data-testid="video-player"]').getByTestId('fake-player')).toBeVisible()
    }

    // Sidebar fields were synced into the form
    await expect(page.locator('input[name="assetId"], #field-assetId').first()).toHaveValue(/\S/)
    await expect(page.locator('input[name="provider"], #field-provider').first()).toHaveValue(provider)

    // Captions
    const captions = page.getByTestId('video-captions')
    await captions.getByTestId('video-caption-language').fill('en')
    await captions.getByTestId('video-caption-file').setInputFiles(VTT)
    await expect(captions.locator('code', { hasText: /^en$/ })).toBeVisible({ timeout: 30_000 })

    // Downloads
    if (bunny) {
      await expect(page.getByText('Downloads are managed in your Bunny Stream library settings.')).toBeVisible()
      await expect(page.getByTestId('video-downloads')).toHaveCount(0)
    } else {
      const downloads = page.getByTestId('video-downloads')
      await downloads.getByTestId('video-enable-default').click()
      await expect(downloads.getByTestId('video-download-default')).toBeVisible()
      if (!real) {
        await expect(downloads.getByTestId('video-download-default')).toHaveText(/ready/, { timeout: 15_000 })
      }
    }

    // The list shows a thumbnail for ready videos
    const docUrl = page.url()
    await page.goto(LIST)
    await expect(page.locator('img[src*="thumbnail.jpg"]').first()).toBeVisible({ timeout: 30_000 })

    // Delete (via the REST API with the browser session – Payload's delete UI differs between v3 and v4;
    // the provider clean-up hook itself is covered by the integration suite).
    const id = docUrl.split('/').pop()!
    const res = await page.request.delete(`/api/videos/${id}`)
    expect(res.status()).toBe(200)
    await page.goto(LIST)
    await expect(page.getByRole('link', { name: 'sample-2s' })).toHaveCount(0)
  })

  test('resumable upload from the create view', async ({ page }) => {
    await page.goto(`${LIST}/create`)
    await expect(page.getByTestId('video-dropzone')).toBeVisible({ timeout: 60_000 })
    await uploadFrom(page, LARGE)
    await expect(page.getByTestId('video-player')).toBeVisible()
  })

  test('import from URL', async ({ page }) => {
    // Real providers need an origin that supports HEAD/range requests.
    const url = real
      ? 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
      : 'https://example.com/clips/imported-clip.mp4'
    await page.goto(LIST)
    await page.getByTestId('video-open-import').click()
    await page.getByTestId('video-import-url').fill(url)
    await page.getByTestId('video-import-submit').click()
    await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/, { timeout: 60_000 })
    await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
    await expect(page.locator('input[name="title"], #field-title').first()).toHaveValue(
      real ? 'Big_Buck_Bunny_360_10s_1MB' : 'imported-clip',
    )
  })

  test('posts can reference a video', async ({ page }) => {
    await page.goto('/admin/collections/posts/create')
    await expect(page.locator('#field-video, [id*="field-video"]').first()).toBeVisible({ timeout: 60_000 })
  })

  test('replacing a video keeps the original until the replacement is ready', async ({ page }) => {
    const doc = await openReadyVideo(page, 'e2e replace')
    await page.getByRole('button', { name: 'Replace video' }).click()
    await expect(page.getByText('Upload a replacement video')).toBeVisible()
    await page.getByTestId('video-file-input').setInputFiles(SMALL)
    // Wait for the swap itself: the status still reads "Ready" (the original's) right after picking the file.
    await expect
      .poll(async () => {
        const current = await getDoc(page, doc.id)
        return current.assetId !== doc.assetId && !current.replacedAssetId
      }, { timeout: READY_TIMEOUT })
      .toBe(true)
    await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
    await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 60_000 })
    if (!real) {
      // The original is deleted at the provider once the replacement is ready.
      expect((await page.request.post(`${FAKE_URL}/__fake/assets/${doc.assetId}/status`, { data: { status: 'ready' } })).status()).toBe(404)
    }
  })

  test('captions: VTT upload and delete, AI generation; downloads can be removed', async ({ page }) => {
    await openReadyVideo(page, 'e2e captions')
    const captions = page.getByTestId('video-captions')
    const row = (lang: string) => captions.locator('tr', { has: page.locator('code', { hasText: new RegExp(`^${lang}$`) }) })

    await captions.getByTestId('video-caption-language').fill('fr')
    await captions.getByTestId('video-caption-file').setInputFiles(VTT)
    await expect(row('fr')).toBeVisible({ timeout: 30_000 })
    await row('fr').getByRole('button', { name: 'Delete' }).click()
    await expect(captions.getByText('No captions yet.')).toBeVisible({ timeout: 30_000 })

    await captions.getByTestId('video-caption-language').fill('es')
    await captions.getByRole('button', { name: 'Generate with AI' }).click()
    if (real && bunny) {
      // Bunny accepts the request and transcribes in the background (verified on a real library);
      // the track is listed as pending AI work until Bunny reports it, and can be removed meanwhile.
      await expect(row('es-auto')).toContainText('(AI)', { timeout: 30_000 })
      await row('es-auto').getByRole('button', { name: 'Delete' }).click()
      await expect(captions.getByText('No captions yet.')).toBeVisible({ timeout: 30_000 })
    } else if (real) {
      // The public sample has no audio track: Cloudflare refuses, and the error must stay visible.
      const alert = captions.getByRole('alert')
      await expect(alert).toContainText(/audio/i, { timeout: 30_000 })
      await page.waitForTimeout(4000)
      await expect(alert).toContainText(/audio/i)
    } else {
      const aiTrack = bunny ? 'es-auto' : 'es'
      await expect(row(aiTrack)).toContainText('(AI)', { timeout: 30_000 })
      if (bunny) {
        await expect(row(aiTrack)).toContainText('ready', { timeout: 30_000 })
      }
      await row(aiTrack).getByRole('button', { name: 'Delete' }).click()
      await expect(captions.getByText('No captions yet.')).toBeVisible({ timeout: 30_000 })
    }
    if (bunny) {
      return // downloads are a library setting (covered in the first test)
    }

    // Cloudflare can't create audio downloads for the audio-less real sample, so use MP4 there.
    const type = real ? 'default' : 'audio'
    const downloads = page.getByTestId('video-downloads')
    await downloads.getByTestId(`video-enable-${type}`).click()
    await expect(downloads.getByTestId(`video-download-${type}`)).toBeVisible({ timeout: 30_000 })
    await downloads
      .locator('tr', { has: page.getByTestId(`video-download-${type}`) })
      .getByRole('button', { name: 'Remove' })
      .click()
    await expect(downloads.getByTestId(`video-enable-${type}`)).toBeVisible({ timeout: 30_000 })
  })

  test('errors from caption and download actions stay visible', async ({ page }) => {
    test.skip(real, 'simulates API failures')
    await openReadyVideo(page, 'e2e action errors')
    const fail = (message: string) => (route: import('@playwright/test').Route) =>
      route.fulfill({ body: JSON.stringify({ errors: [{ message }] }), contentType: 'application/json', status: 502 })
    await page.route('**/captions/*/generate', fail('Missing Audio: The video must contain audio'))
    const captions = page.getByTestId('video-captions')
    if (bunny) {
      await captions.getByRole('button', { name: 'Generate with AI' }).click()
      await expect(captions.getByRole('alert')).toContainText('Missing Audio')
      await page.waitForTimeout(4000)
      await expect(captions.getByRole('alert')).toContainText('Missing Audio')
      return // no per-video downloads
    }
    await page.route('**/downloads', (route) =>
      route.request().method() === 'POST' ? fail('Downloads are not available')(route) : route.continue(),
    )

    await captions.getByRole('button', { name: 'Generate with AI' }).click()
    await expect(captions.getByRole('alert')).toContainText('Missing Audio')
    const downloads = page.getByTestId('video-downloads')
    await downloads.getByTestId('video-enable-default').click()
    await expect(downloads.getByRole('alert')).toContainText('Downloads are not available')

    // Background refreshes must not clear them.
    await page.waitForTimeout(4000)
    await expect(captions.getByRole('alert')).toContainText('Missing Audio')
    await expect(downloads.getByRole('alert')).toContainText('Downloads are not available')
  })

  test('library-wide signing is shown read-only', async ({ page }) => {
    test.skip(!bunny, 'Bunny only: signing is a library setting')
    const doc = await openReadyVideo(page, 'e2e library signing')
    await expect(page.getByTestId('video-library-signing')).toContainText('library-wide setting in Bunny Stream')
    await expect(page.locator('input[name="signedPlayback"], #field-signedPlayback').first()).toBeDisabled()
    await expect(page.getByTestId('video-player')).toHaveAttribute('src', new RegExp(`/embed/\\d+/${doc.assetId}\\?autoplay=false`))
    // Allowed origins are a library setting too, and the poster is chosen at upload.
    await expect(page.locator('#field-allowedOrigins')).toHaveCount(0)
    await expect(page.locator('#field-thumbnailTime')).toHaveCount(0)
  })

  test('private videos play through a signed token', async ({ page }) => {
    test.skip(bunny, 'signing is per library on Bunny (see the test above and test/int/bunny)')
    const doc = await getDoc(page, (await openReadyVideo(page, 'e2e signed')).id)
    const player = page.getByTestId('video-player')
    await expect(player).toHaveAttribute('src', new RegExp(P.iframePath(doc)))

    const patch = await page.request.patch(`/api/videos/${doc.id}`, { data: { signedPlayback: true } })
    expect(patch.status()).toBe(200)
    await page.reload()
    await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: 60_000 })
    // A JWT (three base64url segments) in the player URL: in place of the video id (Cloudflare), or as
    // playback-token next to a new signed playback id (Mux).
    await expect(player).toHaveAttribute('src', P.signedIframe, { timeout: 30_000 })
    await expect(player).not.toHaveAttribute('src', new RegExp(P.playerId(doc)))
    if (!real) {
      await expect(page.frameLocator('[data-testid="video-player"]').getByTestId('fake-player')).toBeVisible()
    }
  })

  test('processing errors from the provider are shown', async ({ page }) => {
    test.skip(real, 'needs the fake server to force an error state')
    const doc = await openReadyVideo(page, 'e2e error')
    const res = await page.request.post(`${FAKE_URL}/__fake/assets/${doc.assetId}/status`, {
      data: { error: { code: 'ERR_NON_VIDEO', message: 'The upload is not a video' }, status: 'error' },
    })
    expect(res.status()).toBe(200)
    await page.getByTestId('video-sync').click()
    await expect(page.getByTestId('video-status')).toHaveText(/Error/)
    await expect(page.getByTestId('video-video-field').getByRole('alert')).toContainText('ERR_NON_VIDEO')
    await expect(page.getByTestId('video-video-field').getByRole('alert')).toContainText('The upload is not a video')
    await expect(page.getByTestId('video-player')).toHaveCount(0)
  })

  test('resumable uploads can be paused and resumed', async ({ page }) => {
    test.skip(real, 'intercepts the fake upload endpoint')
    const release = await holdUploads(page)
    await page.goto(`${LIST}/create`)
    await page.getByTestId('video-file-input').setInputFiles(LARGE)
    const progress = page.getByTestId('video-upload-progress')
    await expect(progress).toContainText('Uploading', { timeout: 30_000 })
    await progress.getByRole('button', { name: 'Pause' }).click()
    await expect(progress).toContainText('Paused')
    release()
    await progress.getByRole('button', { name: 'Resume' }).click()
    await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/, { timeout: 60_000 })
    await expect(page.getByTestId('video-status')).toHaveText(/Ready/, { timeout: READY_TIMEOUT })
  })

  test('cancelling an upload returns to the dropzone', async ({ page }) => {
    test.skip(real, 'intercepts the fake upload endpoint')
    const release = await holdUploads(page)
    await page.goto(`${LIST}/create`)
    await page.getByTestId('video-file-input').setInputFiles(LARGE)
    const progress = page.getByTestId('video-upload-progress')
    await expect(progress).toContainText('Uploading', { timeout: 30_000 })
    await progress.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByTestId('video-dropzone')).toBeVisible()
    await expect(progress).toHaveCount(0)
    release()
  })

  test('posts expose playback URLs for a referenced video and show it in the admin', async ({ page }) => {
    const doc = await getDoc(page, (await openReadyVideo(page, 'e2e referenced video')).id)
    const created = await page.request.post('/api/posts', { data: { title: 'e2e post', video: doc.id } })
    expect(created.status()).toBe(201)
    const { doc: post } = (await created.json()) as { doc: { id: number | string } }

    const read = (await (await page.request.get(`/api/posts/${post.id}?depth=1`)).json()) as {
      video: { playback: { urls: { hls: string; iframe: string } } }
    }
    expect(new URL(read.video.playback.urls.iframe).pathname.endsWith(P.iframePath(doc))).toBe(true)
    expect(read.video.playback.urls.hls).toMatch(P.hls)

    await page.goto(`/admin/collections/posts/${post.id}`)
    await expect(page.getByText('e2e referenced video').first()).toBeVisible({ timeout: 60_000 })
    await page.request.delete(`/api/posts/${post.id}`)
  })
})
