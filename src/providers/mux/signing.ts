import { createPrivateKey } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import { signRs256Jwt } from '../jwt.js'

/**
 * @description Token audiences (`aud`). A signed playback id needs one token per kind of request.
 *
 * @see https://www.mux.com/docs/guides/secure-video-playback
 */
export const MUX_AUDIENCES = {
	/** @description Animated GIF / WebP (`image.mux.com/{id}/animated.gif`). */
	gif: 'g',
	/** @description Timeline hover previews (`image.mux.com/{id}/storyboard.vtt`). */
	storyboard: 's',
	/** @description Thumbnails (`image.mux.com/{id}/thumbnail.jpg`). */
	thumbnail: 't',
	/** @description The stream (`stream.mux.com/{id}.m3u8`), its captions and static renditions (MP4). */
	video: 'v',
} as const

export type MuxAudience = keyof typeof MUX_AUDIENCES

export interface MuxSigningKeyInput {
	/** @description Signing key id (`MUX_SIGNING_KEY_ID`). */
	keyId: string
	/**
	 * @description The private key: base64-encoded PEM as returned by Mux
	 * (`MUX_SIGNING_KEY_PRIVATE`), or a raw PEM.
	 */
	privateKey: string
}

export type SignMuxTokenArgs = {
	/**
	 * @description Extra claims, e.g. thumbnail options (`time`, `width`…) or
	 * `playback_restriction_id`.
	 */
	claims?: Record<string, number | string>
	/** @description Seconds until the token expires. Default 3600. */
	expiresIn?: number
	/** @description Override "now" (unix seconds), mainly for tests. */
	now?: number
	/** @description The signed playback id. */
	playbackId: string
	type: MuxAudience
} & MuxSigningKeyInput

const keyCache = new Map<string, KeyObject>()

/**
 * @description Parses a Mux signing key: base64-encoded PEM (as Mux returns it) or PEM, PKCS#1 or
 * PKCS#8.
 */
export const parseMuxSigningKey = (privateKey: string): KeyObject => {
	const cached = keyCache.get(privateKey)
	if (cached) {
		return cached
	}
	let pem = privateKey.trim()
	if (!pem.includes('-----BEGIN')) {
		pem = Buffer.from(pem, 'base64').toString('utf8').trim()
	}
	// PEMs pasted into env files often carry literal "\n" sequences.
	pem = pem.replaceAll(String.raw`\n`, '\n')
	if (!pem.includes('-----BEGIN')) {
		throw new Error(
			'A Mux signing key must be a PEM private key, or the base64-encoded PEM that Mux returns.',
		)
	}
	const key = createPrivateKey({ format: 'pem', key: pem })
	if (key.asymmetricKeyType !== 'rsa') {
		throw new Error(`Mux signing keys must be RSA keys (got ${key.asymmetricKeyType}).`)
	}
	keyCache.set(privateKey, key)
	return key
}

/**
 * @description Creates a Mux playback token (RS256 JWT) for one audience. Image options for signed
 * thumbnails and GIFs (`time`, `width`, `height`, `fit_mode`…) must be passed in `claims`, not in
 * the URL.
 */
export const signMuxToken = (args: SignMuxTokenArgs): string => {
	const { claims, expiresIn = 3600, keyId, playbackId, type } = args
	if (!playbackId) {
		throw new Error('signMuxToken: playbackId is required')
	}
	if (!keyId) {
		throw new Error('signMuxToken: keyId is required')
	}
	// JavaScript callers may pass any type.
	const audiences: Partial<Record<string, string>> = MUX_AUDIENCES
	const aud = Object.hasOwn(audiences, type) ? audiences[type] : undefined
	if (aud === undefined) {
		throw new Error(`signMuxToken: unknown token type "${type}"`)
	}
	if (!(expiresIn > 0)) {
		throw new Error('signMuxToken: expiresIn must be a positive number of seconds')
	}
	const now = Math.floor(args.now ?? Date.now() / 1000)
	const header = { alg: 'RS256', kid: keyId, typ: 'JWT' }
	// Extra claims first, so they can never override the standard ones.
	const payload = { ...claims, aud, exp: now + Math.floor(expiresIn), kid: keyId, sub: playbackId }
	return signRs256Jwt(header, payload, parseMuxSigningKey(args.privateKey))
}

/** @description Decodes (without verifying) a JWT's header and payload. */
export { decodeJwt as decodeMuxToken } from '../jwt.js'
