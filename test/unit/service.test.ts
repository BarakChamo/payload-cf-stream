import { describe, expect, it } from 'vitest'

import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { assetToDocData } from '../../src/service.js'
import type { VideoPluginOptions } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'
import { collection, fieldNamed, pluginConfig } from './options-support.js'

const videos = (providers: VideoPluginOptions['providers']) =>
	collection(pluginConfig({ providers }, { collections: [] }), 'videos')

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
		expect(data.lastSyncedAt).toMatch(/\S/u)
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
	it('receive each provider’s id, label and capabilities, and never its credentials', () => {
		const videosCollection = videos([
			cloudflareStream({
				accountId: 'acc',
				apiToken: 'super-secret-token',
				webhook: { secret: 'whsec' },
			}),
			new StubProvider(),
		])
		const [uploader] = typed<{ clientProps: Record<string, unknown> }[]>(
			defined(defined(videosCollection.admin).components).beforeListTable,
		)
		expect(defined(uploader).clientProps).toMatchObject({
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
		const serialized =
			JSON.stringify(videosCollection.fields) + JSON.stringify(videosCollection.admin)
		expect(serialized).not.toContain('super-secret-token')
		expect(serialized).not.toContain('whsec')
	})

	it('defaults the provider field to the default provider', () => {
		const { fields } = videos([new StubProvider({ id: 'a' }), new StubProvider({ id: 'b' })])
		expect(fieldNamed(fields, 'provider')).toMatchObject({
			defaultValue: 'a',
			index: true,
			type: 'text',
		})
	})
})
