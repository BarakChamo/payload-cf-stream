import { describe, expect, it } from 'vitest'

import {
	decodeTusMetadata,
	encodeTusMetadata,
	normalizeTusChunkSize,
	TUS_CHUNK_MULTIPLE,
	TUS_DEFAULT_CHUNK_SIZE,
	TUS_MAX_CHUNK_SIZE,
	TUS_MIN_CHUNK_SIZE,
} from '../../../src/providers/cloudflare/tus.js'

describe('encodeTusMetadata', () => {
	it('base64-encodes values and emits flags without values', () => {
		const header = encodeTusMetadata({
			maxdurationseconds: 600,
			name: 'My Video',
			requiresignedurls: true,
		})
		expect(header).toBe(
			`maxdurationseconds ${Buffer.from('600').toString('base64')},name ${Buffer.from('My Video').toString('base64')},requiresignedurls`,
		)
	})

	it('omits false / null / undefined values', () => {
		expect(encodeTusMetadata({ a: undefined, b: null, c: false })).toBe('')
	})

	it('round-trips through decodeTusMetadata (unicode safe)', () => {
		const input = {
			expiry: '2030-01-01T00:00:00Z',
			name: 'Vidéo 🎬, with comma',
			requiresignedurls: true,
		}
		expect(decodeTusMetadata(encodeTusMetadata(input))).toStrictEqual(input)
	})

	it('rejects keys with spaces or commas', () => {
		expect(() => encodeTusMetadata({ 'bad key': 'x' })).toThrow(/Invalid tus metadata key/u)
		expect(() => encodeTusMetadata({ 'a,b': 'x' })).toThrow(/Invalid tus metadata key "a,b"/u)
	})

	it('decodes empty / missing headers', () => {
		expect(decodeTusMetadata(undefined)).toStrictEqual({})
		expect(decodeTusMetadata('')).toStrictEqual({})
	})
})

describe('normalizeTusChunkSize', () => {
	it('defaults to the recommended size', () => {
		expect(normalizeTusChunkSize()).toBe(TUS_DEFAULT_CHUNK_SIZE)
		expect(normalizeTusChunkSize(Number.NaN)).toBe(TUS_DEFAULT_CHUNK_SIZE)
		expect(normalizeTusChunkSize(-1)).toBe(TUS_DEFAULT_CHUNK_SIZE)
	})

	it('clamps into [5MiB, 200MiB] and rounds down to 256KiB multiples', () => {
		expect(normalizeTusChunkSize(1)).toBe(TUS_MIN_CHUNK_SIZE)
		expect(normalizeTusChunkSize(10 ** 12)).toBe(TUS_MAX_CHUNK_SIZE)
		const odd = normalizeTusChunkSize(TUS_MIN_CHUNK_SIZE + 1000)
		expect(odd % TUS_CHUNK_MULTIPLE).toBe(0)
		expect(odd).toBe(TUS_MIN_CHUNK_SIZE)
	})
})
