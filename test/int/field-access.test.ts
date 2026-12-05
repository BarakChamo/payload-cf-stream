/**
 * @description Endpoint responses apply field-level read access: the plugin writes with access
 * overridden, so the documents it returns are re-read as the caller.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CAPABILITIES, createVideoDoc, setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { cleanup, json } from './_helpers.js'
import type { DocResponse } from './_helpers.js'

const roleOf = (user: unknown): unknown =>
	typeof user === 'object' && user !== null && 'role' in user ? user.role : undefined

const role =
	(...roles: string[]) =>
	({ req }: { req: { user?: unknown } }) =>
		roles.includes(String(roleOf(req.user)))

let ctx: TestContext

beforeAll(async () => {
	ctx = await setupTestPayload({
		pluginOptions: {
			collection: {
				override: (collection) => ({
					...collection,
					access: {
						create: role('admin', 'editor'),
						delete: role('admin'),
						read: () => true,
						update: role('admin', 'editor'),
					},
					fields: [
						...collection.fields,
						{
							name: 'internalNote',
							type: 'text',
							access: { read: role('admin') },
							defaultValue: 'admins only',
						},
					],
				}),
			},
		},
	})
})

afterAll(async () => {
	await cleanup(ctx)
})

describe('endpoint responses and field access', () => {
	it.skipIf(!CAPABILITIES.importFromUrl)(
		'import leaves out fields the caller cannot read',
		async () => {
			const res = await ctx.api('POST', `/${SLUG}/import`, {
				as: 'editor',
				body: { url: 'https://example.com/a.mp4' },
			})
			expect(res.status).toBe(201)
			const { doc } = await json<DocResponse>(res)
			expect(doc.id).toBeDefined()
			expect(doc).not.toHaveProperty('internalNote')
		},
	)

	it('sync leaves out fields the caller cannot read, and admins still see them', async () => {
		const { doc } = await createVideoDoc(ctx)
		const asEditor = await json<DocResponse>(
			await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' }),
		)
		expect(asEditor.doc.id).toBe(doc.id)
		expect(asEditor.doc).not.toHaveProperty('internalNote')
		const asAdmin = await json<DocResponse>(
			await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'admin' }),
		)
		expect(asAdmin.doc.internalNote).toBe('admins only')
	})
})
