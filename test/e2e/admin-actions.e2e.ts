import { expect, test } from '@playwright/test'
import type { Route } from '@playwright/test'

import {
	bunny,
	FAKE_URL,
	getDoc,
	holdUploads,
	IMPORT_URL,
	LARGE,
	LIST,
	openReadyVideo,
	P,
	provider,
	READY_TIMEOUT,
	real,
	useAdminSession,
} from './admin.shared.js'
import type { Doc } from './admin.shared.js'
import { fetchJson, readJson } from './http.js'

/** @description Answers a request with a provider-style API error. */
const fail = (message: string) => async (route: Route) =>
	route.fulfill({
		body: JSON.stringify({ errors: [{ message }] }),
		contentType: 'application/json',
		status: 502,
	})

test.describe('Video admin UI: actions, signing and upload controls', () => {
	useAdminSession()

	test('errors from caption and download actions stay visible', async ({ page }) => {
		test.skip(real, 'simulates API failures')
		await openReadyVideo(page, 'e2e action errors')
		await page.route('**/captions/*/generate', fail('Missing Audio: The video must contain audio'))
		const captions = page.getByTestId('video-captions')
		if (bunny) {
			await captions.getByRole('button', { name: 'Generate with AI' }).click()
			await expect(captions.getByRole('alert')).toContainText('Missing Audio')
			await page.waitForTimeout(4000)
			await expect(captions.getByRole('alert')).toContainText('Missing Audio')
			// No per-video downloads
			return
		}
		await page.route('**/downloads', async (route) =>
			route.request().method() === 'POST'
				? fail('Downloads are not available')(route)
				: route.continue(),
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
		await expect(page.getByTestId('video-library-signing')).toContainText(
			'for every Bunny Stream video',
		)
		await expect(
			page.locator('input[name="signedPlayback"], #field-signedPlayback').first(),
		).toBeDisabled()
		await expect(page.getByTestId('video-player')).toHaveAttribute(
			'src',
			new RegExp(`/embed/\\d+/${doc.assetId}\\?autoplay=false`, 'u'),
		)
		// Allowed origins are a library setting too, and the poster is chosen at upload.
		await expect(page.locator('#field-allowedOrigins')).toHaveCount(0)
		await expect(page.locator('#field-thumbnailTime')).toHaveCount(0)
	})

	test('private videos play through a signed token', async ({ page }) => {
		test.skip(bunny, 'signing is per library on Bunny (see the test above and test/int/bunny)')
		test.skip(real, 'needs the dev app’s private (signed) provider, configured with the fakes')
		// Signing is one setting per provider: the dev app's `<provider>-private` signs every video.
		const res = await page.request.post('/api/videos/import', {
			data: { provider: `${provider}-private`, title: 'e2e signed', url: IMPORT_URL },
		})
		expect(res.status()).toBe(201)
		const { doc } = await readJson<{ doc: Doc & { signedPlayback?: boolean } }>(res)
		expect(doc.signedPlayback).toBe(true)
		await page.goto(`${LIST}/${doc.id}`)
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
		await expect(page.getByTestId('video-library-signing')).toContainText(
			'Signed playback is on for every',
		)
		await expect(
			page.locator('input[name="signedPlayback"], #field-signedPlayback').first(),
		).toBeDisabled()
		// A JWT (three base64url segments) in the player URL: in place of the video id (Cloudflare), or as
		// playback-token next to the signed playback id (Mux).
		const player = page.getByTestId('video-player')
		await expect(player).toHaveAttribute('src', P.signedIframe, { timeout: 30_000 })
		await expect(
			page.frameLocator('[data-testid="video-player"]').getByTestId('fake-player'),
		).toBeVisible()
	})

	test('processing errors from the provider are shown', async ({ page }) => {
		test.skip(real, 'needs the fake server to force an error state')
		const doc = await openReadyVideo(page, 'e2e error')
		const res = await page.request.post(`${FAKE_URL}/__fake/assets/${doc.assetId}/status`, {
			data: {
				error: { code: 'ERR_NON_VIDEO', message: 'The upload is not a video' },
				status: 'error',
			},
		})
		expect(res.status()).toBe(200)
		await page.getByTestId('video-sync').click()
		await expect(page.getByTestId('video-status')).toHaveText(/Error/u)
		await expect(page.getByTestId('video-video-field').getByRole('alert')).toContainText(
			'ERR_NON_VIDEO',
		)
		await expect(page.getByTestId('video-video-field').getByRole('alert')).toContainText(
			'The upload is not a video',
		)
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
		await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/u, { timeout: 60_000 })
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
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

	test('posts expose playback URLs for a referenced video and show it in the admin', async ({
		page,
	}) => {
		const opened = await openReadyVideo(page, 'e2e referenced video')
		const doc = await getDoc(page, opened.id)
		const created = await page.request.post('/api/posts', {
			data: { title: 'e2e post', video: doc.id },
		})
		expect(created.status()).toBe(201)
		const { doc: post } = await readJson<{ doc: { id: number | string } }>(created)

		const read = await fetchJson<{
			video: { playback: { urls: { hls: string; iframe: string } } }
		}>(page.request.get(`/api/posts/${post.id}?depth=1`))
		expect(new URL(read.video.playback.urls.iframe).pathname.endsWith(P.iframePath(doc))).toBe(true)
		expect(read.video.playback.urls.hls).toMatch(P.hls)

		await page.goto(`/admin/collections/posts/${post.id}`)
		await expect(page.getByText('e2e referenced video').first()).toBeVisible({ timeout: 60_000 })
		await page.request.delete(`/api/posts/${post.id}`)
	})
})
