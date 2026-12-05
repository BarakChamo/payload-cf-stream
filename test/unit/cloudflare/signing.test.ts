import { generateKeyPair, verify } from 'node:crypto'
import type { JsonWebKey, KeyObject } from 'node:crypto'
import { promisify } from 'node:util'

import { beforeAll, describe, expect, it } from 'vitest'

import {
	decodeStreamToken,
	MAX_TOKEN_TTL_SECONDS,
	parseSigningKey,
	signStreamToken,
} from '../../../src/providers/cloudflare/signing.js'
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'

const generateKeyPairAsync = promisify(generateKeyPair)

let publicKey: KeyObject
let pem: string
let jwk: JsonWebKey

beforeAll(async () => {
	const pair = await generateKeyPairAsync('rsa', { modulusLength: 2048 })
	publicKey = pair.publicKey
	pem = pair.privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
	jwk = pair.privateKey.export({ format: 'jwk' })
})

const verifyJwt = (token: string) => {
	const [h, p, s] = token.split('.')
	return verify(
		'RSA-SHA256',
		Buffer.from(`${h}.${p}`),
		publicKey,
		Buffer.from(defined(s), 'base64url'),
	)
}

describe('signStreamToken', () => {
	it('produces a valid RS256 JWT with Cloudflare claims', () => {
		const token = signStreamToken({
			expiresIn: 600,
			keyId: 'key-1',
			now: 1_700_000_000,
			pem,
			videoUID: 'abc123',
		})
		expect(verifyJwt(token)).toBe(true)
		const { header, payload } = decodeStreamToken(token)
		expect(header).toStrictEqual({ alg: 'RS256', kid: 'key-1', typ: 'JWT' })
		expect(payload).toStrictEqual({ exp: 1_700_000_600, kid: 'key-1', sub: 'abc123' })
	})

	it('accepts base64-wrapped PEM exactly as Cloudflare returns it', () => {
		const token = signStreamToken({
			keyId: 'k',
			pem: Buffer.from(pem).toString('base64'),
			videoUID: 'v',
		})
		expect(verifyJwt(token)).toBe(true)
	})

	it('accepts PEMs with escaped newlines (from .env files)', () => {
		const token = signStreamToken({
			keyId: 'k2',
			pem: pem.replaceAll('\n', String.raw`\n`),
			videoUID: 'v',
		})
		expect(verifyJwt(token)).toBe(true)
	})

	it('accepts JWK as object, JSON string, and base64 JSON', () => {
		for (const input of [
			jwk,
			JSON.stringify(jwk),
			Buffer.from(JSON.stringify(jwk)).toString('base64'),
		]) {
			const token = signStreamToken({
				jwk: input,
				keyId: `jwk-${typeof input}-${JSON.stringify(input).length}`,
				videoUID: 'v',
			})
			expect(verifyJwt(token)).toBe(true)
		}
	})

	it('includes nbf, downloadable and accessRules when given', () => {
		const accessRules = [
			{ action: 'allow' as const, country: ['US'], type: 'ip.geoip.country' as const },
			{ action: 'block' as const, type: 'any' as const },
		]
		const token = signStreamToken({
			accessRules,
			downloadable: true,
			keyId: 'k',
			notBefore: -30,
			now: 1000,
			pem,
			videoUID: 'v',
		})
		expect(decodeStreamToken(token).payload).toMatchObject({
			accessRules,
			downloadable: true,
			nbf: 970,
		})
	})

	it('caps expiry at 24 hours', () => {
		const token = signStreamToken({ expiresIn: 10 ** 9, keyId: 'k', now: 0, pem, videoUID: 'v' })
		expect(decodeStreamToken(token).payload.exp).toBe(MAX_TOKEN_TTL_SECONDS)
	})

	it('validates inputs', () => {
		expect(() => signStreamToken({ keyId: 'k', pem, videoUID: '' })).toThrow(/videoUID/u)
		expect(() => signStreamToken({ keyId: '', pem, videoUID: 'v' })).toThrow(/keyId/u)
		expect(() => signStreamToken({ expiresIn: 0, keyId: 'k', pem, videoUID: 'v' })).toThrow(
			/expiresIn/u,
		)
		const rules = Array.from({ length: 6 }, () => ({
			action: 'allow' as const,
			type: 'any' as const,
		}))
		expect(() => signStreamToken({ accessRules: rules, keyId: 'k', pem, videoUID: 'v' })).toThrow(
			/5 access rules/u,
		)
	})

	it('rejects non-RSA keys and missing key material', async () => {
		const { privateKey: ecKey } = await generateKeyPairAsync('ec', { namedCurve: 'P-256' })
		const ec = ecKey.export({
			format: 'pem',
			type: 'pkcs8',
		})
		expect(() => parseSigningKey({ keyId: 'ec', pem: ec.toString() })).toThrow(/RSA/u)
		expect(() => parseSigningKey(typed({ keyId: 'none' }))).toThrow(/pem.*jwk/u)
	})
})

describe('decodeStreamToken', () => {
	it('throws on malformed tokens', () => {
		expect(() => decodeStreamToken('nope')).toThrow(/Malformed/u)
	})
})
