import { createPrivateKey, createSign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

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

const base64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url')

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
	pem = pem.replaceAll('\\n', '\n')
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
	const aud = MUX_AUDIENCES[type]
	if (!aud) {
		throw new Error(`signMuxToken: unknown token type "${String(type)}"`)
	}
	if (!(expiresIn > 0)) {
		throw new Error('signMuxToken: expiresIn must be a positive number of seconds')
	}
	const now = Math.floor(args.now ?? Date.now() / 1000)
	const header = { alg: 'RS256', kid: keyId, typ: 'JWT' }
	// Extra claims first, so they can never override the standard ones.
	const payload = { ...claims, aud, exp: now + Math.floor(expiresIn), kid: keyId, sub: playbackId }
	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
	const signature = createSign('RSA-SHA256')
		.update(signingInput)
		.sign(parseMuxSigningKey(args.privateKey))
	return `${signingInput}.${base64url(signature)}`
}

/** @description Decodes (without verifying) a JWT's header and payload. */
export const decodeMuxToken = (
	token: string,
): { header: Record<string, unknown>; payload: Record<string, unknown> } => {
	const [h, p] = token.split('.')
	if (!h || !p) {
		throw new Error('Malformed token')
	}
	return {
		header: JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<string, unknown>,
		payload: JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>,
	}
}
