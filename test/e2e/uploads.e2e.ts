import path from 'node:path'

import { expect, test } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'

import { defined } from '../helpers/defined.js'
import { login as loginAdmin } from './auth.js'
import { fetchJson, readJson, statusOf } from './http.js'

/**
 * @description Upload flows beyond a single admin upload: several files at once from the list view,
 * uploading from a `videoField` in another collection, and site members uploading from the frontend
 * (examples/frontend/member-upload) with ownership, moderation and upload rules.
 */
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const SMALL = path.join(fixtures, 'sample-2s.mp4')
const LARGE = path.join(fixtures, 'sample-4s-large.mp4')
const VTT = path.join(fixtures, 'sample.en.vtt')
const real = process.env.E2E_REAL_PROVIDER === '1'
const READY_TIMEOUT = real ? 480_000 : 30_000

interface Doc {
	id: number | string
	moderation?: string
	owner?: unknown
	status?: string
	title?: string
}

const findVideos = async (page: Page, title: string): Promise<Doc[]> => {
	const { docs } = await fetchJson<{ docs: Doc[] }>(
		page.request.get(`/api/videos?where[title][equals]=${encodeURIComponent(title)}&depth=0`),
	)
	return docs
}

/** @description A page in its own browser context, so its session doesn't mix with the admin's. */
const freshPage = async (browser: Browser) => {
	const context = await browser.newContext()
	return context.newPage()
}

test.describe('Upload flows', () => {
	test.afterAll(async ({ browser }) => {
		const page = await freshPage(browser)
		await loginAdmin(page)
		await page.request.delete('/api/videos?where[id][exists]=true&limit=100')
		await page.request.delete('/api/posts?where[id][exists]=true&limit=100')
		await page.close()
	})

	test('uploads several files at once from the list view', async ({ page }) => {
		await loginAdmin(page)
		await page.goto('/admin/collections/videos')
		// The dev config overrides this string through `i18n.translations`; the rest stay the plugin's.
		await expect(page.getByTestId('video-list-intro')).toHaveText(
			/^Uploads go straight from your browser to .+\.$/u,
		)
		await expect(page.getByTestId('video-open-upload')).toHaveText('Upload video')
		await page.getByTestId('video-open-upload').click()
		await page.getByTestId('video-file-input').setInputFiles([SMALL, LARGE])

		const items = page.getByTestId('video-bulk-item')
		await expect(items).toHaveCount(2)
		await expect(items.filter({ hasText: 'sample-2s.mp4' })).toHaveAttribute(
			'data-status',
			'done',
			{ timeout: 120_000 },
		)
		await expect(items.filter({ hasText: 'sample-4s-large.mp4' })).toHaveAttribute(
			'data-status',
			'done',
			{ timeout: 120_000 },
		)
		await expect(page.getByTestId('video-bulk-summary')).toHaveText('2 of 2 uploaded')

		// Each file became its own video, titled after the file, and links to it.
		for (const title of ['sample-2s', 'sample-4s-large']) {
			expect(await findVideos(page, title)).toHaveLength(1)
		}
		await items.filter({ hasText: 'sample-2s.mp4' }).getByRole('link').click()
		await expect(page).toHaveURL(/\/collections\/videos\/[^/]+$/u)
		await expect(page.getByTestId('video-status')).toHaveText(/Ready/u, { timeout: READY_TIMEOUT })
	})

	test('shows webhook setup on the videos list', async ({ page }) => {
		test.skip(real, 'The real account may have a webhook configured')
		await loginAdmin(page)
		await page.goto('/admin/collections/videos')
		const panel = page.getByTestId('video-webhook-status')
		await expect(panel).toBeVisible({ timeout: 60_000 })
		// The dev app sets no webhook secret: the panel says so and explains the setup.
		const line = panel.locator('details').first()
		await expect(line).toHaveAttribute('data-tone', 'muted')
		await expect(line).toContainText('webhook: off')
		await line.locator('summary').click()
		await expect(line.getByTestId('video-webhook-url')).toHaveText(
			/\/api\/videos\/webhook\/(?:cloudflare|mux|bunny)$/u,
		)
		await expect(line.locator('ol li').first()).toBeVisible()
	})

	test('uploads a new video from a videoField and selects it', async ({ page }) => {
		await loginAdmin(page)
		await page.goto('/admin/collections/posts/create')
		await page.locator('input[name="title"]').fill('Post with an uploaded video')
		await page.getByTestId('video-relationship-upload').click()
		await page
			.getByTestId('video-relationship-field')
			.getByTestId('video-file-input')
			.setInputFiles(SMALL)
		await expect(page.getByTestId('video-relationship-field').getByRole('status')).toContainText(
			'Uploaded',
			{ timeout: 120_000 },
		)
		// The picker shows the new video.
		await expect(page.getByTestId('video-relationship-field')).toContainText('sample-2s')

		await page.getByRole('button', { name: 'Save' }).click()
		await expect(page).toHaveURL(/\/collections\/posts\/(?!create$)[^/]+$/u, { timeout: 30_000 })
		const postId = defined(page.url().split('/').pop(), 'post id')
		const post = await fetchJson<{ video?: Doc }>(page.request.get(`/api/posts/${postId}?depth=1`))
		expect(post.video).toMatchObject({ title: 'sample-2s' })
	})

	test('members upload from the frontend: ownership, review, and upload rules', async ({
		browser,
	}) => {
		const member = await freshPage(browser)
		await member.goto('/examples/member-upload')
		await member.getByLabel('Email').fill('member@example.com')
		await member.getByLabel('Password').fill('member')
		await member.getByRole('button', { name: 'Sign in' }).click()
		await expect(member.getByText('Signed in as member@example.com')).toBeVisible({
			timeout: 30_000,
		})

		// Upload rules are checked before anything is uploaded.
		await member.getByLabel('Video file').setInputFiles(VTT)
		await member.getByRole('button', { name: 'Upload' }).click()
		await expect(member.locator('.pvs-uploader-error')).toContainText("isn't allowed")

		await member.getByLabel('Video file').setInputFiles(SMALL)
		await member.getByLabel('Title').fill('Member clip')
		await member.getByRole('button', { name: 'Upload' }).click()
		await expect(member.locator('form.pvs-uploader')).toHaveAttribute('data-phase', 'ready', {
			timeout: READY_TIMEOUT,
		})
		await expect(member.getByText('Your video is ready.')).toBeVisible()

		const mine = member.getByTestId('member-videos').locator('li', { hasText: 'Member clip' })
		await expect(mine).toHaveAttribute('data-moderation', 'pending', { timeout: 30_000 })
		await expect(mine).toContainText('Waiting for review')

		// Video documents are private in the dev app (admins, and each member's own). Visitors watch
		// videos embedded in public pages, once an admin approves them.
		const admin = await freshPage(browser)
		await loginAdmin(admin)
		const [video] = await findVideos(admin, 'Member clip')
		expect(video).toMatchObject({ moderation: 'pending', status: 'ready' })
		const videoId = defined(video, 'member video').id
		const created = await admin.request.post('/api/pages', {
			data: { heroVideo: videoId, title: 'Member clip page' },
		})
		expect(created.status()).toBe(201)
		const {
			doc: { id: pageId },
		} = await readJson<{ doc: { id: number | string } }>(created)

		await admin.request.post('/api/members', {
			data: { email: 'other-member@example.com', name: 'Other', password: 'other' },
		})
		const other = await freshPage(browser)
		expect(
			await statusOf(
				other.request.post('/api/members/login', {
					data: { email: 'other-member@example.com', password: 'other' },
				}),
			),
		).toBe(200)
		const visitor = await freshPage(browser)

		// Pending: not watchable, even where embedded.
		await visitor.goto(`/examples/video/${pageId}`)
		await expect(visitor.getByRole('heading', { name: 'Member clip page' })).toBeVisible()
		await expect(visitor.locator('iframe')).toHaveCount(0)

		// Members can't approve their own videos; admins can.
		await member.request.patch(`/api/videos/${videoId}`, { data: { moderation: 'approved' } })
		expect(await fetchJson<Doc>(admin.request.get(`/api/videos/${videoId}`))).toMatchObject({
			moderation: 'pending',
		})
		expect(
			await statusOf(
				admin.request.patch(`/api/videos/${videoId}`, { data: { moderation: 'approved' } }),
			),
		).toBe(200)

		// Approved: logged-out visitors watch it on the page, but still can't read the video document.
		await visitor.goto(`/examples/video/${pageId}`)
		await expect(visitor.locator('iframe')).toHaveCount(1, { timeout: 30_000 })
		expect(await statusOf(visitor.request.get(`/api/videos/${videoId}`))).toBe(403)
		// Other members can't read, edit or delete it either.
		expect(await statusOf(other.request.get(`/api/videos/${videoId}`))).toBe(404)
		expect(
			await statusOf(
				other.request.patch(`/api/videos/${videoId}`, { data: { title: 'Taken over' } }),
			),
		).not.toBe(200)
		expect(await statusOf(other.request.delete(`/api/videos/${videoId}`))).not.toBe(200)
		await admin.request.delete(`/api/pages/${pageId}`)

		await member.reload()
		await expect(
			member.getByTestId('member-videos').locator('li', { hasText: 'Member clip' }),
		).toContainText('Published')

		await Promise.all([member.close(), admin.close(), other.close(), visitor.close()])
	})
})
