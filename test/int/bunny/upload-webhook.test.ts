/**
 * @description Bunny uploads (tus signed on the server, import, replace) and webhooks (re-fetch,
 * EventId, age).
 */
import { Upload } from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { BUNNY_WEBHOOK_STATUS } from '../../../src/providers/bunny/types.js'
import { defined } from '../../helpers/defined.js'
import { setupBunnyPayload, SLUG, waitFor } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import type { Doc, DocResponse } from '../_helpers.js'
import { notificationOf, startHookReceiver } from './_hook-receiver.js'

const SECRET = 'bunny-read-only-key'
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
	ctx = await setupBunnyPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})

afterAll(async () => {
	await cleanup(ctx)
})

/** @description The body of `POST /upload` on Bunny: a tus upload signed on the server. */
interface BunnyUploadBody {
	assetId: string
	id: number | string
	upload: {
		endpoint: string
		headers: Record<string, string>
		metadata: Record<string, string>
		protocol: string
		ref: { assetId?: string }
	}
}

const uploadJson = async (body: object) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body })
	return { body: await json<BunnyUploadBody>(res), res }
}

const tusUpload = async (upload: BunnyUploadBody['upload'], file: Buffer) =>
	new Promise<void>((resolve, reject) => {
		new Upload(file, {
			endpoint: upload.endpoint,
			headers: upload.headers,
			metadata: { filename: 'clip.mp4', filetype: 'video/mp4', ...upload.metadata },
			onError: reject,
			onSuccess: () => {
				resolve()
			},
			retryDelays: [],
		}).start()
	})

const postWebhook = async (body: string, headers: Record<string, string>) =>
	ctx.api('POST', `/${SLUG}/webhook/bunny`, { body, headers })

const webhookStatus = async (body: string, headers: Record<string, string>): Promise<number> => {
	const res = await postWebhook(body, headers)
	return res.status
}

const sync = async (id: number | string): Promise<Doc> => {
	const res = await ctx.api('POST', `/${SLUG}/${id}/sync`, { as: 'editor' })
	const { doc } = await json<DocResponse>(res)
	return doc
}

const syncUntilReady = async (id: number | string): Promise<Doc> => {
	const doc = await waitFor(async () => {
		const synced = await sync(id)
		return synced.status === 'ready' ? synced : null
	})
	return defined(doc, 'the ready document')
}

/** @description Whether the fake received a `method` request to a path ending in `suffix`. */
const requested = (method: string, suffix: string) =>
	ctx.fake.requests.some((r) => r.method === method && r.path.endsWith(suffix))

/** @description An upload whose file has arrived at the fake. */
const pending = async () => {
	const { body } = await uploadJson({ size: 10 })
	ctx.fake.simulateUpload({ assetId: body.assetId })
	return body
}

const statusOf = async (id: number | string) => {
	const doc = await readDoc(ctx, id)
	return doc.status
}

describe('Bunny uploads', () => {
	it('creates the video, then the browser uploads straight to Bunny with signed tus headers', async () => {
		const { body, res } = await uploadJson({
			filename: 'Holiday clip.mp4',
			size: 2048,
			title: 'Holiday',
		})
		expect(res.status).toBe(201)
		const guid = body.assetId
		expect(body.upload).toMatchObject({
			endpoint: `${ctx.fake.url}/tusupload`,
			headers: { LibraryId: ctx.fake.libraryId, VideoId: guid },
			metadata: { title: 'Holiday' },
			protocol: 'tus',
			ref: { assetId: guid },
		})
		expect(body.upload.headers.AuthorizationSignature).toMatch(/^[0-9a-f]{64}$/u)
		expect(JSON.stringify(body)).not.toContain(ctx.fake.apiKey)
		await expect(readDoc(ctx, body.id)).resolves.toMatchObject({
			assetId: guid,
			provider: 'bunny',
			status: 'waiting',
		})

		await tusUpload(body.upload, Buffer.alloc(2048, 1))
		expect(defined(ctx.fake.videos.get(guid), 'the video').storageSize).toBe(2048)
		const doc = await syncUntilReady(body.id)
		expect(doc).toMatchObject({
			duration: 5,
			height: 720,
			progress: 100,
			readyToStream: true,
			title: 'Holiday',
			width: 1280,
		})
	})

	it('reports encoding progress while transcoding', async () => {
		const { body } = await uploadJson({ size: 10 })
		ctx.fake.simulateUpload({ assetId: body.assetId })
		ctx.fake.setStatus(body.assetId, 'processing')
		const doc = await sync(body.id)
		expect(doc).toMatchObject({ progress: 50, status: 'processing' })
	})

	it('imports by URL: Bunny fetches the file, the plugin finds the new video and names it', async () => {
		const res = await ctx.api('POST', `/${SLUG}/import`, {
			as: 'editor',
			body: { title: 'Trailer', url: 'https://example.com/t.mp4' },
		})
		expect(res.status).toBe(201)
		const { doc } = await json<DocResponse>(res)
		const video = ctx.fake.videos.get(defined(doc.assetId, 'assetId'))
		expect(defined(video, 'the video').title).toBe('Trailer')
		expect([...ctx.fake.videos.values()].some((v) => v.title.startsWith('pvs-import-'))).toBe(false)
		expect(requested('POST', '/videos/fetch')).toBe(true)
	})

	it('replaces a video with a new one and deletes the old one once the new one is ready', async () => {
		const first = await uploadJson({ size: 10, title: 'Replace me' })
		ctx.fake.simulateUpload({ assetId: first.body.assetId })
		ctx.fake.setStatus(first.body.assetId, 'ready')
		await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })

		const second = await uploadJson({ id: first.body.id, size: 10 })
		expect(second.body.assetId).not.toBe(first.body.assetId)
		// The original keeps playing until the replacement is ready.
		await expect(readDoc(ctx, first.body.id)).resolves.toMatchObject({
			assetId: second.body.assetId,
			replacedAssetId: first.body.assetId,
		})
		expect(ctx.fake.hasAsset(first.body.assetId)).toBe(true)

		ctx.fake.simulateUpload({ assetId: second.body.assetId })
		ctx.fake.setStatus(second.body.assetId, 'ready')
		await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })
		await expect(readDoc(ctx, first.body.id)).resolves.toMatchObject({
			assetId: second.body.assetId,
			replacedAssetId: null,
			status: 'ready',
		})
		expect(ctx.fake.hasAsset(first.body.assetId)).toBe(false)
	})
})

describe('Bunny webhooks', () => {
	it('re-fetches the video, so the state comes from the API, not the event', async () => {
		const { assetId, id } = await pending()
		ctx.fake.setStatus(assetId, 'ready')
		// An older "Queued" event arriving late still leaves the document ready.
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET, {
			Status: BUNNY_WEBHOOK_STATUS.Queued,
		})
		const res = await postWebhook(body, headers)
		expect(res.status).toBe(200)
		await expect(json<unknown>(res)).resolves.toStrictEqual({ matched: true, ok: true })
		await expect(readDoc(ctx, id)).resolves.toMatchObject({ readyToStream: true, status: 'ready' })

		const late = ctx.fake.buildWebhook(assetId, SECRET, { Status: BUNNY_WEBHOOK_STATUS.Encoding })
		await expect(webhookStatus(late.body, late.headers)).resolves.toBe(200)
		await expect(statusOf(id)).resolves.toBe('ready')
	})

	it('drops duplicate deliveries by EventId', async () => {
		const { assetId } = await pending()
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET, { EventId: 'evt-dup-1' })
		await expect(webhookStatus(body, headers)).resolves.toBe(200)
		const before = ctx.fake.requests.length
		const duplicate = await postWebhook(body, headers)
		await expect(json<unknown>(duplicate)).resolves.toStrictEqual({
			matched: false,
			ok: true,
		})
		expect(ctx.fake.requests).toHaveLength(before)
	})

	it('rejects stale and tampered notifications', async () => {
		const { assetId } = await pending()
		const old = ctx.fake.buildWebhook(assetId, SECRET, {
			Timestamp: new Date(Date.now() - 7 * 3_600_000).toISOString().replace('Z', ''),
		})
		await expect(webhookStatus(old.body, old.headers)).resolves.toBe(400)
		const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
		await expect(webhookStatus(body.replace(assetId, 'someone-else'), headers)).resolves.toBe(401)
		const forged = ctx.fake.buildWebhook(assetId, 'not-the-read-only-key')
		await expect(webhookStatus(body, forged.headers)).resolves.toBe(401)
	})

	it('accepts the notifications the fake library sends as videos are processed', async () => {
		const { received, server, url } = await startHookReceiver()
		ctx.fake.library.webhookUrl = url
		try {
			const { body } = await uploadJson({ size: 10 })
			ctx.fake.simulateUpload({ assetId: body.assetId })
			const mine = () => received.filter((r) => notificationOf(r).VideoGuid === body.assetId)
			await waitFor(() =>
				mine().some((r) => notificationOf(r).Status === BUNNY_WEBHOOK_STATUS.Finished),
			)
			for (const hook of mine()) {
				const res = await postWebhook(hook.body, hook.headers)
				expect(res.status).toBe(200)
			}
			expect(mine().map((r) => notificationOf(r).Status)).toStrictEqual([
				BUNNY_WEBHOOK_STATUS.Queued,
				BUNNY_WEBHOOK_STATUS.Encoding,
				BUNNY_WEBHOOK_STATUS.Finished,
			])
			await expect(readDoc(ctx, body.id)).resolves.toMatchObject({ status: 'ready' })
		} finally {
			ctx.fake.library.webhookUrl = null
			server.close()
		}
	})
})
