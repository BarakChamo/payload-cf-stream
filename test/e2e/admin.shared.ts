import path from 'node:path'

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { login } from './auth.js'
import { fetchJson, readJson } from './http.js'
import { E2E_PROVIDER, expected } from './providers.js'

/** @description What the admin UI suites (admin*.e2e.ts) share: fixtures, settings and helpers. */
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
export const SMALL = path.join(fixtures, 'sample-2s.mp4')
// > 1MB → resumable upload (tus, or several Mux chunks)
export const LARGE = path.join(fixtures, 'sample-4s-large.mp4')
export const VTT = path.join(fixtures, 'sample.en.vtt')
export const LIST = '/admin/collections/videos'
export const real = process.env.E2E_REAL_PROVIDER === '1'
export const provider = E2E_PROVIDER
export const P = expected()
export const READY_TIMEOUT = real ? 480_000 : 30_000
/**
 * @description Bunny manages downloads and signing per library, names AI caption tracks
 * `<lang>-auto` and has no DASH.
 */
export const bunny = provider === 'bunny'

export const FAKE_URL = `http://127.0.0.1:${process.env.E2E_FAKE_PORT}`
export const IMPORT_URL = real
	? 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
	: 'https://example.com/clips/imported-clip.mp4'

export interface Doc {
	id: number | string
	replacedAssetId?: null | string
	assetId: string
	playbackId?: null | string
	title: string
}

/**
 * @description Signs every test in as the dev admin, and deletes every video doc created by the
 * run afterwards (the plugin's afterDelete hook removes them at the provider). Call inside the
 * suite's `test.describe`.
 */
export const useAdminSession = (): void => {
	test.beforeEach(async ({ page }) => {
		await login(page)
	})

	test.afterAll(async ({ browser }) => {
		const page = await browser.newPage()
		await login(page)
		const res = await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
		expect(res.status()).toBeLessThan(500)
		await page.close()
	})
}

/** @description Creates a video through the REST API (browser session) and opens it once it's ready. */
export const openReadyVideo = async (page: Page, title: string): Promise<Doc> => {
	const res = await page.request.post('/api/videos/import', { data: { title, url: IMPORT_URL } })
	expect(res.status()).toBe(201)
	const { doc } = await readJson<{ doc: Doc }>(res)
	await page.goto(`${LIST}/${doc.id}`)
	await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
	return doc
}

export const getDoc = async (
	page: Page,
	id: number | string,
): Promise<Doc & Record<string, unknown>> =>
	fetchJson<Doc & Record<string, unknown>>(page.request.get(`/api/videos/${id}`))

/**
 * @description Holds the requests carrying file data to the (fake) provider until released, so
 * upload controls can be exercised.
 */
export const holdUploads = async (page: Page) => {
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route(P.uploadRequests.url, async (route) => {
		if (route.request().method() === P.uploadRequests.method) {
			await gate
		}
		// The browser may have aborted it meanwhile
		await route.continue().catch(() => {})
	})
	return release
}

export const uploadFrom = async (page: Page, file: string) => {
	await page.getByTestId('video-file-input').setInputFiles(file)
	await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/u, { timeout: 120_000 })
	await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
}
