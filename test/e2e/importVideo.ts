import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

import { fetchJson, readJson } from './http.js'

/**
 * @description Imports a video by URL and waits until the (fake) provider reports it ready. The dev
 * app has no webhook, so this pulls the status with `sync` until it is `ready`.
 */
export const importReadyVideo = async <T extends { id: number | string }>(
	page: Page,
	data: { provider?: string; title: string; url: string },
): Promise<T> => {
	const res = await page.request.post('/api/videos/import', { data })
	expect(res.status()).toBe(201)
	const { doc } = await readJson<{ doc: T }>(res)
	await expect
		.poll(
			async () => {
				const synced = await fetchJson<{ doc?: { status?: string } }>(
					page.request.post(`/api/videos/${doc.id}/sync`),
				)
				return synced.doc?.status
			},
			{ intervals: [500], timeout: 30_000 },
		)
		.toBe('ready')
	return doc
}
