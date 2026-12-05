import { createPrivateKey, createSign } from 'node:crypto'
import type { JsonWebKey as NodeJsonWebKey, KeyObject } from 'node:crypto'

import { isRecord } from '../guards.js'
import type { StreamAccessRule } from './types.js'

/**
 * @description Cloudflare rejects tokens that expire more than 24h in the future: a minute short of
 * it allows for clock skew.
 */
export const MAX_TOKEN_TTL_SECONDS = 24 * 60 * 60 - 60

export type StreamSigningKeyInput = {
	/** @description Key id returned by `POST /stream/keys`. */
	keyId: string
} & (
	| {
			/**
			 * @description JWK, either as an object, JSON string or base64-encoded JSON (as returned by
			 * Cloudflare).
			 */
			jwk: object | string
			pem?: never
	  }
	| {
			jwk?: never
			/** @description PEM private key, raw or base64-encoded (as returned by Cloudflare). */
			pem: string
	  }
)

export type SignStreamTokenArgs = {
	accessRules?: StreamAccessRule[]
	downloadable?: boolean
	/** @description Seconds until the token expires. Defaults to 1 hour, max 24 hours. */
	expiresIn?: number
	/** @description Override "now" (unix seconds) – mainly for tests. */
	now?: number
	/** @description Optional not-before offset in seconds relative to now (may be negative). */
	notBefore?: number
	/** @description Cloudflare Stream video uid. */
	videoUID: string
} & StreamSigningKeyInput

const base64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url')

const looksBase64 = (value: string): boolean =>
	/^[A-Za-z0-9+/=\s]+$/u.test(value) && !value.includes('-----')

const keyCache = new Map<string, KeyObject>()

/**
 * @description Node validates the key's fields; this only checks that it's a JSON object. Node
 * types JWKs as an open record, so any object qualifies.
 */
const isJwkObject = (value: unknown): value is NodeJsonWebKey => isRecord(value)

const parseJwk = (input: object | string): NodeJsonWebKey => {
	let jwk: unknown = input
	if (typeof jwk === 'string') {
		const trimmed = jwk.trim()
		jwk = JSON.parse(
			trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8'),
		)
	}
	if (!isJwkObject(jwk)) {
		throw new Error('A Cloudflare Stream signing key `jwk` must be a JSON object.')
	}
	return jwk
}

/** @description Parses a Stream signing key (PEM or JWK, plain or base64-wrapped) into a KeyObject. */
export const parseSigningKey = (input: StreamSigningKeyInput): KeyObject => {
	const cacheKey = `${input.keyId}:${input.pem ?? (typeof input.jwk === 'string' ? input.jwk : JSON.stringify(input.jwk))}`
	const cached = keyCache.get(cacheKey)
	if (cached) {
		return cached
	}

	let key: KeyObject
	if (input.pem !== undefined && input.pem !== '') {
		let pem = input.pem.trim()
		if (looksBase64(pem)) {
			pem = Buffer.from(pem, 'base64').toString('utf8').trim()
		}
		// Support PEMs with literal "\n" sequences from env files
		pem = pem.replaceAll(String.raw`\n`, '\n')
		key = createPrivateKey({ format: 'pem', key: pem })
	} else if (input.jwk !== undefined && input.jwk !== '') {
		key = createPrivateKey({ format: 'jwk', key: parseJwk(input.jwk) })
	} else {
		throw new Error('A Cloudflare Stream signing key requires either `pem` or `jwk`.')
	}

	if (key.asymmetricKeyType !== 'rsa') {
		throw new Error(
			`Cloudflare Stream signing keys must be RSA keys (got ${key.asymmetricKeyType}).`,
		)
	}
	keyCache.set(cacheKey, key)
	return key
}

/**
 * @description Creates a self-signed Cloudflare Stream playback token (RS256 JWT).
 * The returned token replaces the video uid in any Stream URL.
 *
 * @see https://developers.cloudflare.com/stream/viewing-videos/securing-your-stream/
 */
export const signStreamToken = (args: SignStreamTokenArgs): string => {
	const { accessRules, downloadable, expiresIn = 3600, keyId, notBefore, videoUID } = args
	if (!videoUID) {
		throw new Error('signStreamToken: videoUID is required')
	}
	if (!keyId) {
		throw new Error('signStreamToken: keyId is required')
	}
	if (!(expiresIn > 0)) {
		throw new Error('signStreamToken: expiresIn must be a positive number of seconds')
	}
	if (accessRules && accessRules.length > 5) {
		throw new Error('signStreamToken: Cloudflare allows at most 5 access rules')
	}

	const now = Math.floor(args.now ?? Date.now() / 1000)
	const ttl = Math.min(Math.floor(expiresIn), MAX_TOKEN_TTL_SECONDS)

	const header = { alg: 'RS256', kid: keyId, typ: 'JWT' }
	const payload: Record<string, unknown> = {
		exp: now + ttl,
		kid: keyId,
		sub: videoUID,
	}
	if (notBefore !== undefined) {
		payload.nbf = now + Math.floor(notBefore)
	}
	if (downloadable === true) {
		payload.downloadable = true
	}
	if (accessRules !== undefined && accessRules.length > 0) {
		payload.accessRules = accessRules
	}

	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
	const signature = createSign('RSA-SHA256').update(signingInput).sign(parseSigningKey(args))
	return `${signingInput}.${base64url(signature)}`
}

/** @description Decodes (without verifying) a JWT's header and payload. Useful for debugging/tests. */
export const decodeStreamToken = (
	token: string,
): { header: Record<string, unknown>; payload: Record<string, unknown> } => {
	const [h, p] = token.split('.')
	if (h === undefined || h === '' || p === undefined || p === '') {
		throw new Error('Malformed token')
	}
	const header: unknown = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'))
	const payload: unknown = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))
	if (!isRecord(header) || !isRecord(payload)) {
		throw new Error('Malformed token')
	}
	return { header, payload }
}
