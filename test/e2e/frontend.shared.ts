import { expect, test } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'

import { login } from './auth.js'
import { fetchJson, readJson, statusOf } from './http.js'
import { importReadyVideo } from './importVideo.js'
import { E2E_PROVIDER } from './providers.js'

/**
 * @description What the frontend suites (frontend*.e2e.ts) share: the example pages in
 * examples/frontend, served by the dev app's app/(frontend) routes, against the fake provider
 * (which serves a real HLS rendition).
 */
export interface Doc {
	id: number | string
	assetId: string
	playbackId?: null | string
}

export const bunny = E2E_PROVIDER === 'bunny'

export const createReadyVideo = async (
	page: Page,
	title: string,
	data: Record<string, unknown> = {},
	provider?: string,
): Promise<Doc> => {
	const doc = await importReadyVideo<Doc>(page, {
		provider,
		title,
		url: 'https://example.com/clips/frontend.mp4',
	})
	if (Object.keys(data).length > 0) {
		expect(await statusOf(page.request.patch(`/api/videos/${doc.id}`, { data }))).toBe(200)
	}
	// Re-read: some changes give the video a new playback id (Mux signed playback).
	return fetchJson<Doc>(page.request.get(`/api/videos/${doc.id}`))
}

const lexical = (video: number | string, text: string) => ({
	root: {
		type: 'root',
		children: [
			{
				type: 'paragraph',
				children: [
					{ type: 'text', detail: 0, format: 0, mode: 'normal', style: '', text, version: 1 },
				],
				direction: null,
				format: '',
				indent: 0,
				textFormat: 0,
				version: 1,
			},
			{
				type: 'block',
				fields: {
					id: 'e2e-block',
					blockName: '',
					blockType: 'video',
					caption: 'Inline clip',
					video,
				},
				format: '',
				version: 2,
			},
		],
		direction: null,
		format: '',
		indent: 0,
		version: 1,
	},
})

export interface FrontendPage {
	pageId: number | string
	video: Doc
}

/**
 * @description A ready video and a page that embeds it everywhere the examples look: the hero
 * field, layout blocks (the plugin's and a custom one) and rich text.
 */
const createFrontendPage = async (browser: Browser): Promise<FrontendPage> => {
	const page = await browser.newPage()
	await login(page)
	const video = await createReadyVideo(page, 'Frontend block video')
	const res = await page.request.post('/api/pages', {
		data: {
			content: lexical(video.id, 'Rich text intro'),
			heroVideo: video.id,
			layout: [
				{
					aspectRatio: 'square',
					autoplay: true,
					blockType: 'video',
					caption: 'Hero clip',
					loop: true,
					startTime: 1,
					video: video.id,
				},
				{
					background: video.id,
					blockType: 'hero',
					cta: { href: '/signup', label: 'Sign up' },
					heading: 'Your own block',
				},
			],
			title: 'Frontend example page',
		},
	})
	expect(res.status()).toBe(201)
	const { doc } = await readJson<{ doc: { id: number | string } }>(res)
	await page.close()
	return { pageId: doc.id, video }
}

const removeFrontendPage = async (
	browser: Browser,
	{ pageId, video }: FrontendPage,
): Promise<void> => {
	const page = await browser.newPage()
	await login(page)
	await page.request.delete(`/api/pages/${pageId}`)
	await page.request.delete(`/api/videos/${video.id}`)
	await page.close()
}

/**
 * @description Creates the frontend example page before the suite's tests and removes it after
 * them; `assign` receives it once created.
 */
export const registerFrontendPage = (assign: (frontend: FrontendPage) => void): void => {
	let created: FrontendPage | undefined

	test.beforeAll(async ({ browser }) => {
		created = await createFrontendPage(browser)
		assign(created)
	})

	test.afterAll(async ({ browser }) => {
		if (created !== undefined) {
			await removeFrontendPage(browser, created)
		}
	})
}
