import { expect, type Page, test } from '@playwright/test'

/**
 * Frontend rendering: the example pages in examples/frontend, served by the dev app's
 * app/(frontend) routes, against the fake provider (which serves a real HLS rendition).
 */
test.skip(process.env.E2E_REAL_PROVIDER === '1', 'Uses the fake server’s HLS fixture and test controls')

const login = async (page: Page) => {
  await page.goto('/admin')
  const email = page.locator('input[name="email"]')
  if (await email.isVisible({ timeout: 3000 }).catch(() => false)) {
    await email.fill('dev@payloadcms.com')
    await page.locator('input[name="password"]').fill('test')
    await page.locator('button[type="submit"]').click()
  }
  await expect(page).not.toHaveURL(/login/, { timeout: 60_000 })
}

type Doc = { id: number | string; assetId: string }

const bunny = (process.env.VIDEO_PROVIDER || 'cloudflare') === 'bunny'
/** Path of a video's player iframe at the fake provider. */
const iframePath = (assetId: string) => (bunny ? new RegExp(`^/embed/\\d+/${assetId}$`) : new RegExp(`^/delivery/${assetId}/iframe$`))

const createReadyVideo = async (page: Page, title: string, data: Record<string, unknown> = {}): Promise<Doc> => {
  const res = await page.request.post('/api/videos/import', {
    data: { title, url: 'https://example.com/clips/frontend.mp4' },
  })
  expect(res.status()).toBe(201)
  const { doc } = (await res.json()) as { doc: Doc }
  // No webhook in the dev app: pull the status from the (fake) provider until it's ready.
  await expect
    .poll(
      async () =>
        ((await (await page.request.post(`/api/videos/${doc.id}/sync`)).json()) as { doc?: { status?: string } }).doc?.status,
      { intervals: [500], timeout: 30_000 },
    )
    .toBe('ready')
  if (Object.keys(data).length) {
    expect((await page.request.patch(`/api/videos/${doc.id}`, { data })).status()).toBe(200)
  }
  return doc
}

const lexical = (video: number | string, text: string) => ({
  root: {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', detail: 0, format: 0, mode: 'normal', style: '', text, version: 1 }], direction: null, format: '', indent: 0, textFormat: 0, version: 1 },
      { type: 'block', fields: { id: 'e2e-block', blockName: '', blockType: 'video', caption: 'Inline clip', video }, format: '', version: 2 },
    ],
    direction: null,
    format: '',
    indent: 0,
    version: 1,
  },
})

test.describe('Video blocks and players on the frontend', () => {
  let video: Doc
  let pageId: number | string

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage()
    await login(page)
    video = await createReadyVideo(page, 'Frontend block video')
    const res = await page.request.post('/api/pages', {
      data: {
        content: lexical(video.id, 'Rich text intro'),
        heroVideo: video.id,
        layout: [{ aspectRatio: 'square', autoplay: true, blockType: 'video', caption: 'Hero clip', loop: true, startTime: 1, video: video.id }],
        title: 'Frontend example page',
      },
    })
    expect(res.status()).toBe(201)
    pageId = ((await res.json()) as { doc: { id: number | string } }).doc.id
    await page.close()
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await login(page)
    await page.request.delete(`/api/pages/${pageId}`)
    await page.request.delete(`/api/videos/${video.id}`)
    await page.close()
  })

  test("layout blocks render the provider's player with the editor's settings", async ({ page }) => {
    await page.goto(`/examples/layout-blocks/${pageId}`)
    const figure = page.locator('figure[data-video-block]')
    await expect(figure.locator('figcaption')).toHaveText('Hero clip')
    const iframe = figure.locator('iframe')
    const src = new URL((await iframe.getAttribute('src'))!)
    expect(src.pathname).toMatch(iframePath(video.assetId))
    // Each provider's own parameter names (Bunny: `t`, and autoplay is always explicit).
    expect(Object.fromEntries(src.searchParams)).toEqual(
      bunny ? { autoplay: 'true', loop: 'true', muted: 'true', t: '1s' } : { autoplay: 'true', loop: 'true', muted: 'true', startTime: '1s' },
    )
    await expect(iframe).toHaveAttribute('title', 'Hero clip')
    expect(await figure.locator('[data-video-frame]').evaluate((el) => getComputedStyle(el).aspectRatio)).toBe('1 / 1')
    await expect(page.frameLocator('figure[data-video-block] iframe').getByTestId('fake-player')).toContainText(video.assetId)
  })

  test('rich text renders video blocks through videoJSXConverters', async ({ page }) => {
    await page.goto(`/examples/rich-text/${pageId}`)
    await expect(page.getByText('Rich text intro')).toBeVisible()
    await expect(page.locator('figure[data-video-block] figcaption')).toHaveText('Inline clip')
    await expect(page.locator('figure[data-video-block] iframe')).toHaveAttribute(
      'src',
      new RegExp(bunny ? `/embed/\\d+/${video.assetId}\\?` : `/delivery/${video.assetId}/iframe`),
    )
  })

  test('a custom player (hls.js) plays the HLS source everywhere', async ({ page }) => {
    const segments: string[] = []
    page.on('request', (req) => {
      if ((bunny ? /\/cdn\/.+\/[\w-]+\.(m4s|mp4)$/ : /\/delivery\/.+\/manifest\/.+\.(m4s|mp4)$/).test(req.url())) {
        segments.push(req.url())
      }
    })
    await page.goto(`/examples/custom-player/${pageId}`)
    // Hero video field, layout block and rich-text block all use the same player component.
    const players = page.locator('video[data-player="hls.js"]')
    await expect(players).toHaveCount(3)
    await expect(page.locator('iframe')).toHaveCount(0)
    const hero = players.first()
    await expect(hero).toHaveAttribute(
      'poster',
      new RegExp(bunny ? `/cdn/${video.assetId}/thumbnail.jpg` : `/delivery/${video.assetId}/thumbnails/thumbnail.jpg`),
    )
    // hls.js parsed the manifests and buffered real media from the fake's fixture.
    await expect.poll(() => hero.evaluate((el: HTMLVideoElement) => el.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    expect(await hero.evaluate((el: HTMLVideoElement) => Math.round(el.duration))).toBe(2)
    expect(segments.some((u) => u.endsWith('/init.mp4'))).toBe(true)
    // The layout block's settings reach the player.
    const block = players.nth(1)
    expect(await block.evaluate((el: HTMLVideoElement) => ({ loop: el.loop, muted: el.muted }))).toEqual({ loop: true, muted: true })
  })

  test('private videos without a signing key are signed in the browser with the visitor’s session', async ({ page }) => {
    test.skip(bunny, 'Bunny signs per library, locally on the server (covered in test/int/bunny)')
    await login(page)
    const privateVideo = await createReadyVideo(page, 'Private frontend video', { signedPlayback: true })
    const created = await page.request.post('/api/pages', { data: { heroVideo: privateVideo.id, title: 'Private page' } })
    expect(created.status()).toBe(201)
    const id = ((await created.json()) as { doc: { id: number | string } }).doc.id
    try {
      // The dev app has no signing key, so the server can't sign; the browser asks the playback endpoint.
      const playback = page.waitForResponse((res) => res.url().includes(`/api/videos/${privateVideo.id}/playback`))
      await page.goto(`/examples/video/${id}`)
      await expect(page.getByRole('heading', { name: 'Private page' })).toBeVisible()
      expect((await playback).status()).toBe(200)
      const src = (await page.locator('[data-video-frame] iframe').getAttribute('src'))!
      expect(src).not.toContain(privateVideo.assetId) // the signed token replaces the uid
      await expect(page.frameLocator('[data-video-frame] iframe').getByTestId('fake-player')).toContainText(privateVideo.assetId)

      // The same page with a custom player: hls.js loads the signed manifest.
      const manifest = page.waitForResponse((res) => /\/delivery\/[^/]+\/manifest\/video\.m3u8$/.test(res.url()))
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
    await expect(page.locator('[data-video-block-label]').first()).toContainText('Hero clip', { timeout: 60_000 })
  })
})
