import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
	embedViewToken,
	hexEquals,
	tusUploadSignature,
} from '../../../src/providers/bunny/signing.js'
import { signedEmbedUrl } from '../../../src/providers/bunny/urls.js'

describe('tus upload signature', () => {
	it('is hex SHA256 of libraryId + apiKey + expires + videoId', () => {
		const expected = createHash('sha256').update('12345api-key1700000000video-guid').digest('hex')
		expect(
			tusUploadSignature({
				apiKey: 'api-key',
				expires: 1_700_000_000,
				libraryId: 12_345,
				videoId: 'video-guid',
			}),
		).toBe(expected)
		expect(
			tusUploadSignature({
				apiKey: 'api-key',
				expires: 1_700_000_000,
				libraryId: '12345',
				videoId: 'video-guid',
			}),
		).toBe(expected)
		expect(expected).toMatch(/^[0-9a-f]{64}$/u)
	})
})

describe('embed view token', () => {
	it('is hex SHA256 of tokenKey + videoId + expires', () => {
		const expected = createHash('sha256').update('embed-keyvideo-guid1700000000').digest('hex')
		expect(
			embedViewToken({ expires: 1_700_000_000, tokenKey: 'embed-key', videoId: 'video-guid' }),
		).toBe(expected)
	})

	it('is added to the embed URL with expires and explicit autoplay', () => {
		const url = new URL(
			signedEmbedUrl({
				embedBaseUrl: 'https://player.mediadelivery.net',
				expires: 1_700_000_000,
				libraryId: 7,
				tokenKey: 'k',
				videoId: 'g',
			}),
		)
		expect(url.pathname).toBe('/embed/7/g')
		expect(url.searchParams.get('token')).toBe(
			embedViewToken({ expires: 1_700_000_000, tokenKey: 'k', videoId: 'g' }),
		)
		expect(url.searchParams.get('expires')).toBe('1700000000')
		expect(url.searchParams.get('autoplay')).toBe('false')
	})
})

describe('hexEquals', () => {
	it('compares hex strings in constant time, case-insensitively', () => {
		expect(hexEquals('abcd', 'ABCD')).toBe(true)
		expect(hexEquals('abcd', 'abce')).toBe(false)
		expect(hexEquals('abcd', 'abc')).toBe(false)
		expect(hexEquals('zz', 'zz')).toBe(false)
	})
})
