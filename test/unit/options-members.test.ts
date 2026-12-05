import { describe, expect, it } from 'vitest'

import { videoField } from '../../src/fields.js'
import { resolveOptions } from '../../src/options.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'
import {
	base,
	collection,
	fieldNamed,
	fieldNames,
	pluginConfig,
	reqWithUser,
} from './options-support.js'

describe('member upload options', () => {
	it('leaves ownership, moderation and upload rules off by default', () => {
		const o = resolveOptions(base)
		expect(o.ownership).toBeUndefined()
		expect(o.moderation).toBeUndefined()
		expect(o.hooks).toStrictEqual({})
		expect(o.upload).toMatchObject({
			allowedTypes: undefined,
			maxFileSize: undefined,
			validate: undefined,
		})
	})

	it('defaults owners and moderators to the admin user collection', async () => {
		const o = resolveOptions(
			{ ...base, moderation: true, ownership: true },
			{ adminUserSlug: 'admins' },
		)
		expect(o.ownership).toMatchObject({ field: 'owner', relationTo: 'admins' })
		const ownership = defined(o.ownership)
		const moderation = defined(o.moderation)
		const admin = reqWithUser({ collection: 'admins', id: 1 })
		const member = reqWithUser({ collection: 'members', id: 1 })
		const anonymous = reqWithUser(null)
		await expect(Promise.resolve(ownership.canAssign(admin))).resolves.toBe(false)
		expect(moderation.field).toBe('moderation')
		await expect(Promise.resolve(moderation.canModerate(admin))).resolves.toBe(true)
		await expect(Promise.resolve(moderation.canModerate(member))).resolves.toBe(false)
		await expect(Promise.resolve(moderation.canModerate(anonymous))).resolves.toBe(false)
		const req = typed<Parameters<typeof moderation.defaultStatus>[0]['req']>({})
		await expect(
			Promise.resolve(moderation.defaultStatus({ canModerate: true, req })),
		).resolves.toBe('approved')
		await expect(
			Promise.resolve(moderation.defaultStatus({ canModerate: false, req })),
		).resolves.toBe('pending')
	})

	it('accepts custom fields and rules', () => {
		const o = resolveOptions({
			...base,
			moderation: { field: 'review' },
			ownership: { field: 'uploader', relationTo: 'members' },
		})
		expect(o.ownership).toMatchObject({ field: 'uploader', relationTo: 'members' })
		expect(defined(o.moderation).field).toBe('review')
	})

	it('normalises allowed types and validates the upload rules', () => {
		expect(
			resolveOptions({ ...base, upload: { allowedTypes: [' Video/* ', '.MKV'] } }).upload
				.allowedTypes,
		).toStrictEqual(['video/*', '.mkv'])
		expect(() => resolveOptions({ ...base, upload: { maxFileSize: 0 } })).toThrow(/maxFileSize/u)
		expect(() => resolveOptions({ ...base, upload: { maxDurationSeconds: -1 } })).toThrow(
			/maxDurationSeconds/u,
		)
		expect(() => resolveOptions({ ...base, upload: { allowedTypes: [''] } })).toThrow(
			/allowedTypes/u,
		)
		expect(() => resolveOptions({ ...base, upload: { allowedTypes: typed('video/*') } })).toThrow(
			/allowedTypes/u,
		)
		expect(() => resolveOptions({ ...base, upload: { validate: typed('yes') } })).toThrow(
			/validate/u,
		)
		expect(() => resolveOptions({ ...base, hooks: { onReady: typed('no') } })).toThrow(
			/hooks.onReady/u,
		)
		expect(() => resolveOptions({ ...base, ownership: { field: 'owner.id' } })).toThrow(
			/ownership.field/u,
		)
		expect(() =>
			resolveOptions({ ...base, moderation: { field: 'x' }, ownership: { field: 'x' } }),
		).toThrow(/must differ/u)
	})

	it('adds the owner and moderation fields to the collection', () => {
		const config = pluginConfig(
			{ ...base, moderation: true, ownership: true },
			{ admin: { user: 'members' }, collections: [] },
		)
		const { fields } = collection(config, 'videos')
		expect(fieldNamed(fields, 'owner')).toMatchObject({
			relationTo: 'members',
			type: 'relationship',
		})
		expect(fieldNamed(fields, 'moderation')).toMatchObject({ type: 'select' })
		const plain = fieldNames(collection(pluginConfig(base, { collections: [] }), 'videos').fields)
		expect(plain).not.toContain('owner')
		expect(plain).not.toContain('moderation')
	})
})

describe('videoField', () => {
	interface FieldShape {
		admin?: { components?: { Field?: unknown }; description?: string }
		relationTo: string
		type: string
	}

	it('adds the upload input by default', () => {
		const field = typed<FieldShape>(
			videoField({
				name: 'hero',
				admin: { description: 'Hero' },
				collectionSlug: 'clips',
			}),
		)
		expect(field).toMatchObject({ relationTo: 'clips', type: 'relationship' })
		expect(field.admin).toMatchObject({
			components: {
				Field: {
					clientProps: { collectionSlug: 'clips' },
					path: 'payload-video-streaming/client#VideoRelationshipField',
				},
			},
			description: 'Hero',
		})
	})

	it('leaves the default picker with upload: false, and respects a custom Field', () => {
		expect(typed<FieldShape>(videoField({ name: 'hero', upload: false })).admin).toBeUndefined()
		const custom = typed<FieldShape>(
			videoField({
				name: 'hero',
				admin: { components: { Field: 'my#Field' } },
			}),
		)
		expect(defined(defined(custom.admin).components).Field).toBe('my#Field')
	})
})
