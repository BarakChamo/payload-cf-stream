import { describe, expect, it } from 'vitest'

import { resolveOptions } from '../../src/options.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'
import {
	base,
	collection,
	endpointPaths,
	fieldNamed,
	fieldNames,
	findCollection,
	pluginConfig,
} from './options-support.js'

const plugin = (options: object) => pluginConfig({ ...base, ...options })

describe('watermark options', () => {
	it('are off by default: no collection, field or endpoint', () => {
		expect(resolveOptions(base).watermarks).toBeUndefined()
		const config = plugin({})
		expect(findCollection(config, 'video-watermarks')).toBeUndefined()
		expect(fieldNames(collection(config, 'videos').fields)).not.toContain('watermark')
		expect(endpointPaths(collection(config, 'videos'))).not.toContain('/watermarks/options')
	})

	it('fill defaults from the rest of the options', () => {
		expect(resolveOptions({ ...base, watermarks: true }).watermarks).toStrictEqual({
			access: undefined,
			adminGroup: undefined,
			default: undefined,
			imageCollection: undefined,
			override: undefined,
			slug: 'video-watermarks',
		})
		expect(
			resolveOptions({
				...base,
				collection: { adminGroup: 'Media' },
				poster: { imageCollection: 'media' },
				watermarks: { default: ' Brand ' },
			}).watermarks,
		).toStrictEqual({
			access: undefined,
			override: undefined,
			adminGroup: 'Media',
			default: 'Brand',
			imageCollection: 'media',
			slug: 'video-watermarks',
		})
	})

	it('add the collection, the read-only video field and the options endpoint', () => {
		const config = plugin({ watermarks: { access: { read: () => true }, slug: 'logos' } })
		const watermarks = collection(config, 'logos')
		expect(fieldNames(watermarks.fields)).toStrictEqual([
			'name',
			'url',
			'position',
			'row',
			'imageUrl',
			'profiles',
		])
		const access = defined(watermarks.access)
		expect(Object.keys(access).toSorted()).toStrictEqual(['create', 'delete', 'read', 'update'])
		expect(defined(access.read)(typed({}))).toBe(true)
		const field = typed<{ access: { update: () => boolean }; relationTo: string }>(
			fieldNamed(collection(config, 'videos').fields, 'watermark'),
		)
		expect(field.relationTo).toBe('logos')
		expect(field.access.update()).toBe(false)
		expect(endpointPaths(collection(config, 'videos'))).toContain('/watermarks/options')
	})

	it('take an image collection and an override', () => {
		const config = plugin({
			watermarks: {
				imageCollection: 'media',
				override: (c: object) => ({ ...c, custom: { yes: true } }),
			},
		})
		const watermarks = collection(config, 'video-watermarks')
		expect(fieldNames(watermarks.fields)).toContain('image')
		expect(watermarks.custom).toStrictEqual({ yes: true })
	})

	it('keep the collection when the plugin is disabled, without hooks', () => {
		expect(
			collection(plugin({ disabled: true, watermarks: true }), 'video-watermarks').hooks,
		).toStrictEqual({})
	})

	it('reject bad values and clashing slugs', () => {
		expect(() => resolveOptions({ ...base, watermarks: { slug: 'bad slug' } })).toThrow(
			/watermarks.slug/u,
		)
		expect(() => resolveOptions({ ...base, watermarks: { slug: 'videos' } })).toThrow(
			/must differ/u,
		)
		expect(() => resolveOptions({ ...base, watermarks: { default: '' } })).toThrow(
			/watermarks.default/u,
		)
		expect(() => resolveOptions({ ...base, watermarks: { imageCollection: '' } })).toThrow(
			/imageCollection/u,
		)
		expect(() => resolveOptions({ ...base, watermarks: { override: typed('x') } })).toThrow(
			/override/u,
		)
		expect(() => resolveOptions({ ...base, watermarks: typed('yes') })).toThrow(
			/true, false or an object/u,
		)
		expect(() =>
			pluginConfig(
				{ ...base, watermarks: true },
				{ collections: [{ slug: 'video-watermarks', fields: [] }] },
			),
		).toThrow(/"video-watermarks" already exists/u)
	})
})
