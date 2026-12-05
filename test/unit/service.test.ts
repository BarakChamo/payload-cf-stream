import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import { videoPlugin } from '../../src/plugin.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { assetToDocData } from '../../src/service.js'
import { StubProvider } from '../helpers/stubProvider.js'

describe('assetToDocData', () => {
	it('maps a neutral asset and leaves fields the provider does not report untouched', () => {
		const data = assetToDocData('mux', {
			assetId: 'a1',
			playbackId: 'p1',
			readyToStream: true,
			status: 'ready',
		})
		expect(data).toMatchObject({
			assetId: 'a1',
			error: { code: null, message: null },
			playbackId: 'p1',
			provider: 'mux',
			readyToStream: true,
			status: 'ready',
		})
		expect(data.lastSyncedAt).toBeTruthy()
		for (const key of [
			'allowedOrigins',
			'duration',
			'progress',
			'signedPlayback',
			'thumbnailTime',
			'width',
		]) {
			expect(data).not.toHaveProperty(key)
		}
		expect(
			assetToDocData('x', {
				assetId: 'a',
				duration: null,
				readyToStream: false,
				status: 'processing',
			}),
		).toHaveProperty('duration', null)
	})
})

describe('admin components', () => {
	const videos = (providers: Parameters<typeof videoPlugin>[0]['providers']) =>
		(
			videoPlugin({ providers })({ collections: [] } as unknown as Config) as Config
		).collections!.find((c) => c.slug === 'videos')!

	it('receive each provider’s id, label and capabilities, and never its credentials', () => {
		const collection = videos([
			cloudflareStream({
				accountId: 'acc',
				apiToken: 'super-secret-token',
				webhook: { secret: 'whsec' },
			}),
			new StubProvider(),
		])
		const uploader = (
			collection.admin!.components!.beforeListTable as { clientProps: Record<string, unknown> }[]
		)[0]!
		expect(uploader.clientProps).toMatchObject({
			collectionSlug: 'videos',
			defaultProvider: 'cloudflare',
			providers: [
				{
					capabilities: { uploadProtocols: ['post', 'tus'] },
					id: 'cloudflare',
					label: 'Cloudflare Stream',
				},
				{ capabilities: { uploadProtocols: ['put-chunked'] }, id: 'stub', label: 'Stub (stub)' },
			],
		})
		const serialized = JSON.stringify(collection.fields) + JSON.stringify(collection.admin)
		expect(serialized).not.toContain('super-secret-token')
		expect(serialized).not.toContain('whsec')
	})

	it('defaults the provider field to the default provider', () => {
		const field = videos([
			new StubProvider({ id: 'a' }),
			new StubProvider({ id: 'b' }),
		]).fields.find((f) => 'name' in f && f.name === 'provider')
		expect(field).toMatchObject({ defaultValue: 'a', index: true, type: 'text' })
	})
})
