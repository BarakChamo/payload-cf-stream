import type { SanitizedCollectionConfig, SanitizedConfig } from 'payload'
import { buildConfig, getPayload } from 'payload'
import { describe, expect, it } from 'vitest'

import { getVideo, videoPlugin } from '../../src/index.js'
import { createTestDatabase } from '../helpers/db.js'
import { defined } from '../helpers/defined.js'
import { offlineProvider } from '../helpers/payload.js'

const SLUG = 'videos'

const collectionOf = (config: SanitizedConfig, slug: string): SanitizedCollectionConfig =>
	defined(
		config.collections.find((c) => c.slug === slug),
		`the ${slug} collection`,
	)

const hasField = (collection: SanitizedCollectionConfig, name: string): boolean =>
	collection.fields.some((f) => 'name' in f && f.name === name)

/** @description The collection's endpoints (none when they are disabled or unset). */
const endpointsOf = (collection: SanitizedCollectionConfig) =>
	Array.isArray(collection.endpoints) ? collection.endpoints : []

describe('plugin options', () => {
	it('throws a helpful error when the slug collides', async () => {
		const db = await createTestDatabase('sqlite')
		const plugin = videoPlugin({ providers: [offlineProvider()] })
		await expect(
			buildConfig({
				collections: [{ slug: SLUG, fields: [] }],
				db: db.adapter,
				plugins: [plugin],
				secret: 's',
			}),
		).rejects.toThrow(/already exists/u)
	})

	it('supports a custom slug, admin group and override', async () => {
		const db = await createTestDatabase('sqlite')
		const config = await buildConfig({
			db: db.adapter,
			plugins: [
				videoPlugin({
					collection: {
						adminGroup: 'Media',
						override: (c) => ({ ...c, fields: [...c.fields, { name: 'extra', type: 'text' }] }),
						slug: 'clips',
					},
					providers: [offlineProvider()],
				}),
			],
			secret: 's',
			telemetry: false,
		})
		const videos = collectionOf(config, 'clips')
		expect(videos.admin.group).toBe('Media')
		expect(hasField(videos, 'extra')).toBe(true)
		await db.cleanup()
	})

	it('keeps the schema but disables endpoints/hooks/UI when disabled (no providers needed)', async () => {
		const db = await createTestDatabase('sqlite')
		const config = await buildConfig({
			db: db.adapter,
			plugins: [videoPlugin({ disabled: true, providers: [] })],
			secret: 's',
			telemetry: false,
		})
		const videos = collectionOf(config, SLUG)
		expect(hasField(videos, 'assetId')).toBe(true)
		expect(endpointsOf(videos).some((e) => e.path === '/upload')).toBe(false)
		expect(hasField(videos, 'videoField')).toBe(false)
		const payload = await getPayload({ config, key: 'disabled' })
		expect(() => getVideo(payload)).toThrow(/not installed/u)
		await payload.destroy()
		await db.cleanup()
	})

	it('registers a webhook route per provider and the upload endpoints', async () => {
		const db = await createTestDatabase('sqlite')
		const config = await buildConfig({
			db: db.adapter,
			plugins: [videoPlugin({ providers: [offlineProvider()] })],
			secret: 's',
			telemetry: false,
		})
		const paths = endpointsOf(collectionOf(config, SLUG))
		expect(paths.map((e) => `${e.method.toUpperCase()} ${e.path}`)).toStrictEqual(
			expect.arrayContaining([
				'POST /upload',
				'POST /import',
				'POST /sync-pending',
				'POST /webhook/:provider',
				'GET /:id/playback',
			]),
		)
		await db.cleanup()
	})
})
