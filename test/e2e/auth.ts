import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

/**
 * @description Signs the page's browser context in as the dev admin through Payload's login API (the session
 * cookie then applies to the page and to `page.request`), and opens the admin. The E2E server runs
 * without autoLogin, so contexts that don't call this stay logged-out visitors.
 */
export const login = async (page: Page): Promise<void> => {
	const res = await page.request.post('/api/users/login', {
		data: { email: 'dev@payloadcms.com', password: 'test' },
	})
	expect(res.status(), await res.text()).toBe(200)
	await page.goto('/admin')
	await expect(page).not.toHaveURL(/login/u, { timeout: 60_000 })
}
