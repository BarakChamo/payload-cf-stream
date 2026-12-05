import { expect, test } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import {
	bunny,
	FAKE_URL,
	getDoc,
	LARGE,
	LIST,
	openReadyVideo,
	provider,
	READY_TIMEOUT,
	real,
	SMALL,
	uploadFrom,
	useAdminSession,
	VTT,
} from './admin.shared.js'
import { statusOf } from './http.js'

test.describe('Video admin UI', () => {
	useAdminSession()

	test('upload from the list view, watch it process, add captions and downloads, then delete', async ({
		page,
	}) => {
		await page.goto(LIST)
		await expect(page.getByTestId('video-list-uploader')).toBeVisible({ timeout: 60_000 })
		await page.getByTestId('video-open-upload').click()
		await uploadFrom(page, SMALL)

		// Player preview
		const player = page.getByTestId('video-player')
		await expect(player).toBeVisible()
		if (!real) {
			await expect(
				page.frameLocator('[data-testid="video-player"]').getByTestId('fake-player'),
			).toBeVisible()
		}

		// Sidebar fields were synced into the form
		await expect(page.locator('input[name="assetId"], #field-assetId').first()).toHaveValue(/\S/u)
		await expect(page.locator('input[name="provider"], #field-provider').first()).toHaveValue(
			provider,
		)

		// Captions
		const captions = page.getByTestId('video-captions')
		await captions.getByTestId('video-caption-language').fill('en')
		await captions.getByTestId('video-caption-file').setInputFiles(VTT)
		await expect(captions.locator('code', { hasText: /^en$/u })).toBeVisible({ timeout: 30_000 })

		// Downloads
		if (bunny) {
			await expect(
				page.getByText('Downloads are managed in your Bunny Stream library settings.'),
			).toBeVisible()
			await expect(page.getByTestId('video-downloads')).toHaveCount(0)
		} else {
			const downloads = page.getByTestId('video-downloads')
			await downloads.getByTestId('video-enable-default').click()
			await expect(downloads.getByTestId('video-download-default')).toBeVisible()
			if (!real) {
				await expect(downloads.getByTestId('video-download-default')).toHaveText(/ready/u, {
					timeout: 15_000,
				})
			}
		}

		// The list shows a thumbnail for ready videos
		const docUrl = page.url()
		await page.goto(LIST)
		await expect(page.locator('img[src*="thumbnail.jpg"]').first()).toBeVisible({ timeout: 30_000 })

		// Delete (via the REST API with the browser session – Payload's delete UI differs between v3 and v4;
		// the provider clean-up hook itself is covered by the integration suite).
		const id = defined(docUrl.split('/').pop(), 'video id')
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
		await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/u, { timeout: 60_000 })
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
		await expect(page.locator('input[name="title"], #field-title').first()).toHaveValue(
			real ? 'Big_Buck_Bunny_360_10s_1MB' : 'imported-clip',
		)
	})

	test('posts can reference a video', async ({ page }) => {
		await page.goto('/admin/collections/posts/create')
		await expect(page.locator('#field-video, [id*="field-video"]').first()).toBeVisible({
			timeout: 60_000,
		})
	})

	test('replacing a video keeps the original until the replacement is ready', async ({ page }) => {
		const doc = await openReadyVideo(page, 'e2e replace')
		await page.getByRole('button', { name: 'Replace video' }).click()
		await expect(page.getByText('Upload a replacement video')).toBeVisible()
		await page.getByTestId('video-file-input').setInputFiles(SMALL)
		// Wait for the swap itself: the status still reads "Ready" (the original's) right after picking the file.
		await expect
			.poll(
				async () => {
					const current = await getDoc(page, doc.id)
					return current.assetId !== doc.assetId && (current.replacedAssetId ?? '') === ''
				},
				{ timeout: READY_TIMEOUT },
			)
			.toBe(true)
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
		await expect(page.getByTestId('video-player')).toBeVisible({ timeout: 60_000 })
		if (!real) {
			// The original is deleted at the provider once the replacement is ready.
			expect(
				await statusOf(
					page.request.post(`${FAKE_URL}/__fake/assets/${doc.assetId}/status`, {
						data: { status: 'ready' },
					}),
				),
			).toBe(404)
		}
	})

	test('captions: VTT upload and delete, AI generation; downloads can be removed', async ({
		page,
	}) => {
		await openReadyVideo(page, 'e2e captions')
		const captions = page.getByTestId('video-captions')
		const row = (lang: string) =>
			captions.locator('li', {
				has: page.locator('code', { hasText: new RegExp(`^${lang}$`, 'u') }),
			})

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
			await expect(alert).toContainText(/audio/iu, { timeout: 30_000 })
			await page.waitForTimeout(4000)
			await expect(alert).toContainText(/audio/iu)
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
			// Downloads are a library setting (covered in the first test)
			return
		}

		// Cloudflare can't create audio downloads for the audio-less real sample, so use MP4 there.
		const type = real ? 'default' : 'audio'
		const downloads = page.getByTestId('video-downloads')
		await downloads.getByTestId(`video-enable-${type}`).click()
		await expect(downloads.getByTestId(`video-download-${type}`)).toBeVisible({ timeout: 30_000 })
		await downloads
			.locator('li', { has: page.getByTestId(`video-download-${type}`) })
			.getByRole('button', { name: 'Remove' })
			.click()
		await expect(downloads.getByTestId(`video-enable-${type}`)).toBeVisible({ timeout: 30_000 })
	})
})
