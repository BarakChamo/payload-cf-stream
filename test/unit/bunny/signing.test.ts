import { createHash, createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
	cdnToken,
	embedViewToken,
	hexEquals,
	ipToTokenBytes,
	parseDirectoryToken,
	signCdnUrl,
	tusUploadSignature,
	verifyCdnToken,
} from '../../../src/providers/bunny/signing.js'
import { signedEmbedUrl, videoFileSigner } from '../../../src/providers/bunny/urls.js'

const KEY = '229248f0-f007-4bf9-ba1f-bbf1b4ad9d40'

/**
 * @description Vectors produced by Bunny's reference implementation (BunnyWay/BunnyCDN.TokenAuthentication,
 * nodejs/token.js `signUrl`) with these exact inputs, so our port is checked against the original.
 */
const REFERENCE = {
	directory: {
		expected:
			'https://vz-abc.b-cdn.net/bcdn_token=HS256-2W-j9N128Nys0ERubSjO71mpQpH9qzB29t5Vy9ARND8&token_path=%2F3a1c%2F&expires=1700000000/3a1c/playlist.m3u8',
		// SignUrl(url, KEY, 0, '', true, '/3a1c/', '', '', false, 1700000000)
		url: 'https://vz-abc.b-cdn.net/3a1c/playlist.m3u8',
	},
	file: {
		expected:
			'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg?token=HS256-M5EiIItDKMywr_KA2sfokuw178EtLsS28YNYvNUWu0A&expires=1700000000',
		url: 'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg',
	},
	ipAndCountries: {
		// SignUrl(url, KEY, 0, '203.0.113.7', false, '', 'US,CA', '', false, 1700000000)
		expected:
			'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg?token=HS256-1-df0ofiy_sCElDQmV4ek-68QIT8QLj1g0YcWVA4xuBu8&token_countries=US%2CCA&expires=1700000000',
		url: 'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg',
	},
	ipv6: {
		// SignUrl(url, KEY, 0, '2001:db8:1:2:3:4:5:6', false, '', '', '', false, 1700000000)
		expected:
			'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg?token=HS256-1-LFUXakA8FBhcd_TTRj_OFmtKFGUPtdjJt_uBhrF1sB4&expires=1700000000',
		url: 'https://vz-abc.b-cdn.net/3a1c/thumbnail.jpg',
	},
	tokenPathFile: {
		// SignUrl(url, KEY, 0, '', false, '/3a1c/', '', '', false, 1700003600)
		expected:
			'https://vz-abc.b-cdn.net/3a1c/play_720p.mp4?token=HS256-pfwqFfMRzkf3gDy7AFIcSkhSAjlP-7gtGc9trAtzzeg&token_path=%2F3a1c%2F&expires=1700003600',
		url: 'https://vz-abc.b-cdn.net/3a1c/play_720p.mp4',
	},
}

describe('CDN advanced token authentication', () => {
	it('matches the reference implementation for directory tokens', () => {
		expect(
			signCdnUrl(REFERENCE.directory.url, KEY, {
				directory: true,
				expires: 1_700_000_000,
				tokenPath: '/3a1c/',
			}),
		).toBe(REFERENCE.directory.expected)
	})

	it('matches the reference implementation for file tokens', () => {
		expect(signCdnUrl(REFERENCE.file.url, KEY, { expires: 1_700_000_000 })).toBe(
			REFERENCE.file.expected,
		)
		expect(
			signCdnUrl(REFERENCE.tokenPathFile.url, KEY, { expires: 1_700_003_600, tokenPath: '/3a1c/' }),
		).toBe(REFERENCE.tokenPathFile.expected)
	})

	it('matches the reference implementation with IP locking and countries', () => {
		expect(
			signCdnUrl(REFERENCE.ipAndCountries.url, KEY, {
				countriesAllowed: 'US,CA',
				expires: 1_700_000_000,
				userIp: '203.0.113.7',
			}),
		).toBe(REFERENCE.ipAndCountries.expected)
		expect(
			signCdnUrl(REFERENCE.ipv6.url, KEY, {
				expires: 1_700_000_000,
				userIp: '2001:db8:1:2:3:4:5:6',
			}),
		).toBe(REFERENCE.ipv6.expected)
	})

	it('locks IPv6 to its /64 and encodes IPv4 as 4 bytes', () => {
		expect(ipToTokenBytes('203.0.113.7')).toEqual(Buffer.from([203, 0, 113, 7]))
		expect(ipToTokenBytes('2001:db8::1').toString('hex')).toBe('20010db8000000000000000000000000')
		expect(ipToTokenBytes('2001:db8:1:2:ffff::').toString('hex')).toBe(
			'20010db8000100020000000000000000',
		)
		expect(ipToTokenBytes('::ffff:1.2.3.4').toString('hex')).toBe(
			'00000000000000000000000000000000',
		)
		expect(() => ipToTokenBytes('nope')).toThrow(/Invalid IP/)
		// Same /64 → same token.
		const a = cdnToken(KEY, '/x', { expires: 1, userIp: '2001:db8:1:2:3:4:5:6' }).token
		expect(cdnToken(KEY, '/x', { expires: 1, userIp: '2001:db8:1:2:9:9:9:9' }).token).toBe(a)
	})

	it('rejects query parameters in directory tokens and signs them for file tokens', () => {
		expect(() =>
			signCdnUrl('https://h/x/a.m3u8?v=1', KEY, { directory: true, expires: 1 }),
		).toThrow(/query/)
		const url = new URL(signCdnUrl('https://h/x/a.jpg?width=10', KEY, { expires: 5 }))
		expect(url.href).toMatch(/^https:\/\/h\/x\/a\.jpg\?width=10&token=HS256-/)
		// The query parameter is part of the signature: changing it invalidates the token.
		expect(verifyCdnToken(KEY, url.pathname, url.searchParams, { now: 1 })).toEqual({ ok: true })
		url.searchParams.set('width', '20')
		expect(verifyCdnToken(KEY, url.pathname, url.searchParams, { now: 1 }).ok).toBe(false)
	})

	it('verifies tokens like the CDN: expiry, path scope, tampering', () => {
		const now = 1_700_000_000
		const url = new URL(
			signCdnUrl('https://h/cdn/guid/thumbnail.jpg', KEY, {
				expires: now + 60,
				tokenPath: '/cdn/guid/',
			}),
		)
		expect(verifyCdnToken(KEY, url.pathname, url.searchParams, { now })).toEqual({ ok: true })
		// The directory token covers other files of the video…
		expect(verifyCdnToken(KEY, '/cdn/guid/seg0.m4s', url.searchParams, { now })).toEqual({
			ok: true,
		})
		// …but not other videos.
		expect(verifyCdnToken(KEY, '/cdn/other/seg0.m4s', url.searchParams, { now })).toEqual({
			ok: false,
			reason: 'path',
		})
		expect(verifyCdnToken(KEY, url.pathname, url.searchParams, { now: now + 61 })).toEqual({
			ok: false,
			reason: 'expired',
		})
		expect(verifyCdnToken('other-key', url.pathname, url.searchParams, { now })).toEqual({
			ok: false,
			reason: 'invalid',
		})
		const tampered = new URLSearchParams(url.searchParams)
		tampered.set('token_path', '/cdn/')
		expect(verifyCdnToken(KEY, url.pathname, tampered, { now })).toEqual({
			ok: false,
			reason: 'invalid',
		})
		expect(verifyCdnToken(KEY, url.pathname, new URLSearchParams(), { now })).toEqual({
			ok: false,
			reason: 'missing',
		})
	})

	it('signs token_ignore_params=true in place of the query parameters (Bunny advanced token spec)', () => {
		// Token = HS256-Base64URL(HMAC-SHA256(key, signature_path + expires + signing_data)), where signing_data
		// Holds only the `token_*` parameters when token_ignore_params=true.
		const expected = createHmac('sha256', KEY)
			.update('/3a1c/')
			.update('1700000000')
			.update('token_ignore_params=true&token_path=/3a1c/')
			.digest('base64url')
		const hls = signCdnUrl('https://vz-abc.b-cdn.net/3a1c/playlist.m3u8', KEY, {
			directory: true,
			expires: 1_700_000_000,
			ignoreParams: true,
			tokenPath: '/3a1c/',
		})
		expect(hls).toBe(
			`https://vz-abc.b-cdn.net/bcdn_token=HS256-${expected}&token_ignore_params=true&token_path=%2F3a1c%2F&expires=1700000000/3a1c/playlist.m3u8`,
		)
		// A file URL's own parameters stay on the URL but out of the signature.
		const file = new URL(
			signCdnUrl('https://h/3a1c/a.jpg?width=10', KEY, {
				expires: 1_700_000_000,
				ignoreParams: true,
				tokenPath: '/3a1c/',
			}),
		)
		expect(file.searchParams.get('width')).toBe('10')
		expect(file.searchParams.get('token')).toBe(`HS256-${expected}`)
	})

	it('verifies extra query parameters only when the token does not ignore them', () => {
		const now = 1_700_000_000
		const check = (url: string) => {
			const parsed = new URL(url)
			const directory = parseDirectoryToken(parsed.pathname)
			const params = new URLSearchParams([...(directory?.params ?? []), ...parsed.searchParams])
			return verifyCdnToken(KEY, directory?.path ?? parsed.pathname, params, { now }).ok
		}
		const options = { directory: true, expires: now + 60, tokenPath: '/cdn/guid/' }
		const lenient = signCdnUrl('https://h/cdn/guid/playlist.m3u8', KEY, {
			...options,
			ignoreParams: true,
		})
		const strict = signCdnUrl('https://h/cdn/guid/playlist.m3u8', KEY, options)
		expect(check(`${lenient}?CMCD=sid%3D1&_HLS_msn=4`)).toBe(true)
		expect(check(new URL('seg1.m4s?CMCD=x', lenient).toString())).toBe(true)
		expect(check(strict)).toBe(true)
		expect(check(`${strict}?CMCD=sid%3D1`)).toBe(false)
		// Signed query parameters must be sent unchanged.
		const file = signCdnUrl('https://h/cdn/guid/a.jpg?width=10', KEY, { expires: now + 60 })
		expect(check(file)).toBe(true)
		expect(check(file.replace('width=10', 'width=20'))).toBe(false)
		expect(check(`${file}&extra=1`)).toBe(false)
		// Removing token_ignore_params from a lenient token breaks it.
		expect(check(lenient.replace('&token_ignore_params=true', ''))).toBe(false)
	})

	it('parses the path form so playlist-relative requests inherit the token', () => {
		const signed = signCdnUrl('https://h/cdn/guid/playlist.m3u8', KEY, {
			directory: true,
			expires: 1_900_000_000,
			tokenPath: '/cdn/guid/',
		})
		const segment = new URL('stream.m3u8', signed)
		const parsed = parseDirectoryToken(segment.pathname)!
		expect(parsed.path).toBe('/cdn/guid/stream.m3u8')
		expect(verifyCdnToken(KEY, parsed.path, parsed.params, { now: 1_800_000_000 })).toEqual({
			ok: true,
		})
		expect(parseDirectoryToken('/cdn/guid/a.m3u8')).toBeNull()
	})

	it('signs every file of a video with one directory-scoped token', () => {
		const sign = videoFileSigner('https://vz-abc.b-cdn.net', 'guid-1', {
			expires: 1_900_000_000,
			key: KEY,
		})
		const hls = sign('playlist.m3u8', { directory: true })
		const thumb = new URL(sign('thumbnail.jpg'))
		expect(hls).toMatch(
			/^https:\/\/vz-abc\.b-cdn\.net\/bcdn_token=HS256-[\w-]+&token_path=%2Fguid-1%2F&expires=1900000000\/guid-1\/playlist\.m3u8$/,
		)
		expect(thumb.searchParams.get('token_path')).toBe('/guid-1/')
		expect(hls).toContain(`bcdn_token=${thumb.searchParams.get('token')}&`)
	})
})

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
		expect(expected).toMatch(/^[0-9a-f]{64}$/)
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
