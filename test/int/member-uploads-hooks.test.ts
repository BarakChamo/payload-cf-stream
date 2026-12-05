/**
 * @description Site members uploading their own videos: the lifecycle hooks (`afterStatusChange`,
 * `onReady`, `onError`). Runs against any provider's fake.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { defined } from '../helpers/defined.js'
import { SLUG, waitFor } from '../helpers/payload.js'
import { readDoc } from './_helpers.js'
import {
	cleanupMemberSuite,
	resetMemberSuite,
	setupMemberSuite,
	upload,
} from './_member-uploads.js'
import type { MemberSuite } from './_member-uploads.js'

let suite: MemberSuite

beforeAll(async () => {
	suite = await setupMemberSuite()
})

beforeEach(async () => {
	await resetMemberSuite(suite)
})

afterAll(async () => {
	await cleanupMemberSuite(suite)
})

const failure = (status: 'error' | 'ready') =>
	status === 'error' ? { code: 'ERR_TEST', message: 'broken' } : undefined

/**
 * @description Finishes an upload, gives its asset `status` at the provider and syncs until the
 * document has it.
 */
const settle = async (
	id: number | string,
	ref: { assetId?: null | string; uploadId?: null | string },
	status: 'error' | 'ready',
) => {
	const { ctx } = suite
	const { assetId } = ctx.fake.simulateUpload(ref)
	ctx.fake.setStatus(assetId, status, failure(status))
	await ctx.api('POST', `/${SLUG}/${id}/sync`, { as: 'admin' })
	return waitFor(async () => {
		const doc = await readDoc(ctx, id)
		if (doc.status !== status) {
			throw new Error(`still ${String(doc.status)}`)
		}
		return doc
	})
}

const callsTo = (hook: string) => suite.hooks.calls.filter((c) => c.hook === hook)

describe('lifecycle hooks', () => {
	it('calls afterStatusChange for every change and onReady once', async () => {
		const { body } = await upload(suite.ctx, 'admin')
		await settle(body.id, body.upload.ref, 'ready')
		// No change: no hooks.
		await suite.ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'admin' })
		const { calls } = suite.hooks
		expect(calls.find((c) => c.hook === 'afterStatusChange')).toStrictEqual({
			hook: 'afterStatusChange',
			previous: null,
			status: 'waiting',
		})
		const readyChange = defined(calls.at(-2), 'the change to ready')
		expect(readyChange).toMatchObject({ hook: 'afterStatusChange', status: 'ready' })
		expect(callsTo('onReady')).toStrictEqual([
			{ hook: 'onReady', previous: readyChange.previous, status: 'ready' },
		])
		expect(callsTo('onError')).toHaveLength(0)
	})

	it('calls onError when processing fails', async () => {
		const { body } = await upload(suite.ctx, 'admin')
		const doc = await settle(body.id, body.upload.ref, 'error')
		expect(doc.error).toMatchObject({ code: 'ERR_TEST' })
		expect(callsTo('onError')).toHaveLength(1)
		expect(callsTo('onReady')).toHaveLength(0)
	})

	it("pushes the hooks' own edits to the provider", async () => {
		suite.hooks.renameOnReady = true
		try {
			const { body } = await upload(suite.ctx, 'admin')
			const doc = await settle(body.id, body.upload.ref, 'ready')
			expect(doc.title).toBe('Renamed by onReady')
			const asset = await suite.ctx.provider.getAsset({ assetId: defined(doc.assetId, 'assetId') })
			expect(defined(asset, 'the asset').title).toBe('Renamed by onReady')
		} finally {
			suite.hooks.renameOnReady = false
		}
	})

	it('logs hook errors without failing the change', async () => {
		suite.hooks.failHooks = true
		const { body, res } = await upload(suite.ctx, 'admin')
		expect(res.status).toBe(201)
		const doc = await settle(body.id, body.upload.ref, 'ready')
		expect(doc.status).toBe('ready')
		expect(callsTo('onReady').length).toBeGreaterThan(0)
	})
})
