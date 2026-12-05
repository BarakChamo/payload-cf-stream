import type { KeyObject } from 'node:crypto'
import { generateKeyPair, verify } from 'node:crypto'
import { promisify } from 'node:util'

import { beforeAll, describe, expect, it } from 'vitest'

import {
	decodeMuxToken,
	MUX_AUDIENCES,
	parseMuxSigningKey,
	signMuxToken,
} from '../../../src/providers/mux/signing.js'
import { defined } from '../../helpers/defined.js'
import { typed } from '../../helpers/typed.js'

const generateKeyPairAsync = promisify(generateKeyPair)

let publicKey: KeyObject
let pkcs1: string
let pkcs8: string
/** @description What Mux returns from POST /system/v1/signing-keys: a base64-encoded PEM. */
let asMuxReturnsIt: string

const verifies = (token: string) => {
	const [h, p, s] = token.split('.')
	return verify(
		'RSA-SHA256',
		Buffer.from(`${h}.${p}`),
		publicKey,
		Buffer.from(defined(s, 'signature'), 'base64url'),
	)
}

describe('signMuxToken', () => {
	beforeAll(async () => {
		const keys = await generateKeyPairAsync('rsa', { modulusLength: 2048 })
		publicKey = keys.publicKey
		pkcs1 = keys.privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
		pkcs8 = keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
		asMuxReturnsIt = Buffer.from(pkcs1).toString('base64')
	})

	it('signs one RS256 token per audience, verifiable with the public key', () => {
		for (const type of ['gif', 'storyboard', 'thumbnail', 'video'] as const) {
			const aud = MUX_AUDIENCES[type]
			const token = signMuxToken({
				expiresIn: 600,
				keyId: 'kid1',
				now: 1000,
				playbackId: 'pb1',
				privateKey: asMuxReturnsIt,
				type,
			})
			expect(verifies(token)).toBe(true)
			const { header, payload } = decodeMuxToken(token)
			expect(header).toStrictEqual({ alg: 'RS256', kid: 'kid1', typ: 'JWT' })
			expect(payload).toStrictEqual({ aud, exp: 1600, kid: 'kid1', sub: 'pb1' })
		}
		expect(MUX_AUDIENCES).toStrictEqual({ gif: 'g', storyboard: 's', thumbnail: 't', video: 'v' })
	})

	it('puts image options and restrictions in the claims, never over the standard ones', () => {
		const token = signMuxToken({
			claims: {
				aud: 'v',
				fit_mode: 'smartcrop',
				playback_restriction_id: 'r1',
				sub: 'evil',
				time: 3,
				width: 640,
			},
			keyId: 'kid1',
			now: 0,
			playbackId: 'pb1',
			privateKey: pkcs1,
			type: 'thumbnail',
		})
		expect(decodeMuxToken(token).payload).toStrictEqual({
			aud: 't',
			exp: 3600,
			fit_mode: 'smartcrop',
			kid: 'kid1',
			playback_restriction_id: 'r1',
			sub: 'pb1',
			time: 3,
			width: 640,
		})
	})

	it(
		String.raw`accepts PKCS#1 and PKCS#8 PEMs, base64 or raw, and literal \n from env files`,
		() => {
			for (const key of [
				asMuxReturnsIt,
				pkcs1,
				pkcs8,
				Buffer.from(pkcs8).toString('base64'),
				pkcs1.replaceAll('\n', String.raw`\n`),
			]) {
				expect(
					verifies(signMuxToken({ keyId: 'k', playbackId: 'p', privateKey: key, type: 'video' })),
				).toBe(true)
			}
		},
	)

	it('validates its input', async () => {
		const base = { keyId: 'k', playbackId: 'p', privateKey: pkcs1, type: 'video' as const }
		expect(() => signMuxToken({ ...base, playbackId: '' })).toThrow(/playbackId/u)
		expect(() => signMuxToken({ ...base, keyId: '' })).toThrow(/keyId/u)
		expect(() => signMuxToken({ ...base, expiresIn: 0 })).toThrow(/expiresIn/u)
		expect(() => signMuxToken({ ...base, type: typed('drm') })).toThrow(/unknown token type/u)
		expect(() => parseMuxSigningKey('not a key')).toThrow(/PEM/u)
		const ecKeys = await generateKeyPairAsync('ec', { namedCurve: 'P-256' })
		const ec = ecKeys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
		expect(() => parseMuxSigningKey(ec)).toThrow(/RSA/u)
	})

	it('decodes tokens and rejects malformed ones', () => {
		expect(() => decodeMuxToken('nope')).toThrow(/Malformed/u)
	})
})
