/**
 * @description Bunny signatures, all built with node:crypto:
 *
 * - The tus upload signature (`AuthorizationSignature`)
 * - The embed (iframe) view token
 * - CDN "advanced" token authentication (`HS256-…`), including directory tokens for HLS
 *
 * @see https://bunny.net/docs/stream/tus-resumable-uploads
 * @see https://bunny.net/docs/stream/token-authentication
 * @see https://bunny.net/docs/cdn/security/token-authentication/advanced
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

const sha256Hex = (value: string): string =>
	createHash('sha256').update(value, 'utf8').digest('hex')

/**
 * @description `AuthorizationSignature` for a tus upload: hex SHA256 of `libraryId + apiKey +
 * expires + videoId`.
 */
export const tusUploadSignature = (args: {
	apiKey: string
	expires: number
	libraryId: number | string
	videoId: string
}): string => sha256Hex(`${args.libraryId}${args.apiKey}${args.expires}${args.videoId}`)

/**
 * @description Embed view token: hex SHA256 of `tokenKey + videoId + expires` (the library's token
 * authentication key).
 */
export const embedViewToken = (args: {
	expires: number
	tokenKey: string
	videoId: string
}): string => sha256Hex(`${args.tokenKey}${args.videoId}${args.expires}`)

/** @description Constant-time comparison of two hex strings (case-insensitive). */
export const hexEquals = (a: string, b: string): boolean => {
	if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length) {
		return false
	}
	return timingSafeEqual(Buffer.from(a.toLowerCase(), 'hex'), Buffer.from(b.toLowerCase(), 'hex'))
}

/**
 * @description The IP address as bytes for the CDN token: 4 bytes for IPv4, IPv6 masked to its /64
 * prefix.
 */
export const ipToTokenBytes = (ip: string): Buffer => {
	const family = isIP(ip)
	if (family === 4) {
		return Buffer.from(ip.split('.').map(Number))
	}
	if (family !== 6) {
		throw new Error(`Invalid IP address "${ip}"`)
	}
	let value = ip
	let v4: number[] = []
	const lastColon = value.lastIndexOf(':')
	if (value.indexOf('.') > lastColon) {
		v4 = value
			.slice(lastColon + 1)
			.split('.')
			.map(Number)
		value = `${value.slice(0, lastColon)}:0:0`
	}
	const [left = '', right] = value.split('::')
	const head = left ? left.split(':') : []
	const tail = right ? right.split(':') : []
	const groups =
		right === undefined
			? head
			: [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail]
	const bytes = Buffer.alloc(16)
	groups.forEach((group, i) => bytes.writeUInt16BE(Number.parseInt(group, 16), i * 2))
	v4.forEach((byte, i) => (bytes[12 + i] = byte))
	bytes.fill(0, 8)
	return bytes
}

export interface CdnTokenOptions {
	/** @description Comma-separated ISO country codes allowed to use the token. */
	countriesAllowed?: string
	/** @description Comma-separated ISO country codes blocked from using the token. */
	countriesBlocked?: string
	/** @description Unix time (seconds) when the token expires. */
	expires: number
	/** @description Signs `token_ignore_params=true`: the CDN then ignores other query parameters. */
	ignoreParams?: boolean
	/** @description The URL's other query parameters, signed unless `ignoreParams`. */
	query?: Iterable<[string, string]>
	/**
	 * @description Signs a directory: every file whose path starts with this (e.g. `/{guid}/`) is
	 * covered.
	 */
	tokenPath?: string
	/** @description Lock the token to this IP (IPv6 is locked to its /64). */
	userIp?: string
}

/** @description Computes an advanced CDN token (`HS256-…`) for a URL path. */
export const cdnToken = (
	key: string,
	path: string,
	options: CdnTokenOptions,
): { params: [string, string][]; token: string } => {
	if (!key) {
		throw new Error('A CDN token authentication key is required')
	}
	const params: Record<string, string> = {}
	if (options.ignoreParams) {
		params.token_ignore_params = 'true'
	}
	if (options.countriesAllowed) {
		params.token_countries = options.countriesAllowed
	}
	if (options.countriesBlocked) {
		params.token_countries_blocked = options.countriesBlocked
	}
	if (options.tokenPath) {
		params.token_path = options.tokenPath
	}
	// Sorted by code point (the reference implementations agree on this for these keys).
	const byKey = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : a > b ? 1 : 0)
	const sorted = Object.entries(params).sort(byKey)
	const signed = options.ignoreParams ? sorted : [...sorted, ...(options.query ?? [])].sort(byKey)
	const signingData = signed.map(([k, v]) => `${k}=${v}`).join('&')
	const ip = options.userIp ? ipToTokenBytes(options.userIp) : Buffer.alloc(0)
	const digest = createHmac('sha256', key)
		.update(options.tokenPath || path)
		.update(String(options.expires))
		.update(ip)
		.update(signingData)
		.digest('base64url')
	return { params: sorted, token: `HS256-${options.userIp ? '1-' : ''}${digest}` }
}

/**
 * @description Signs a CDN URL with advanced token authentication.
 *
 * - `directory: false`: `…/file?token=HS256-…&expires=…`
 * - `directory: true`: `/bcdn_token=HS256-…&expires=…/file`, so relative URLs inside an HLS playlist
 *   (renditions, segments) inherit the token. Pass `tokenPath` to cover the whole directory.
 */
export const signCdnUrl = (
	url: string,
	key: string,
	options: { directory?: boolean } & CdnTokenOptions,
): string => {
	const parsed = new URL(url)
	if (options.directory && parsed.search) {
		throw new Error('Directory tokens do not support query parameters')
	}
	const { params, token } = cdnToken(key, parsed.pathname, {
		...options,
		query: parsed.searchParams,
	})
	const tail = params.map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')
	const base = `${parsed.protocol}//${parsed.host}`
	if (options.directory) {
		return `${base}/bcdn_token=${token}${tail}&expires=${options.expires}${parsed.pathname}`
	}
	const existing = parsed.search ? `${parsed.search}&` : '?'
	return `${base}${parsed.pathname}${existing}token=${token}${tail}&expires=${options.expires}`
}

/**
 * @description Splits a path signed in directory form (`/bcdn_token=…&expires=…/rest`) into its
 * token parameters and real path.
 */
export const parseDirectoryToken = (
	pathname: string,
): { params: URLSearchParams; path: string } | null => {
	const match = /^\/(bcdn_token=[^/]*)(\/.*)$/.exec(pathname)
	if (!match) {
		return null
	}
	return { params: new URLSearchParams(match[1]), path: match[2]! }
}

/**
 * @description Verifies an advanced CDN token, as the CDN does (used by the fake; handy for your own tests).
 * `params`: the request's token parameters (directory segment) and query string.
 */
export const verifyCdnToken = (
	key: string,
	path: string,
	params: URLSearchParams,
	{ now = Math.floor(Date.now() / 1000), userIp }: { now?: number; userIp?: string } = {},
): { ok: true } | { ok: false; reason: 'expired' | 'invalid' | 'missing' | 'path' } => {
	const token = params.get('token') ?? params.get('bcdn_token')
	const expires = Number(params.get('expires'))
	if (!token || !Number.isFinite(expires)) {
		return { ok: false, reason: 'missing' }
	}
	if (expires < now) {
		return { ok: false, reason: 'expired' }
	}
	const tokenPath = params.get('token_path') ?? undefined
	if (tokenPath && !path.startsWith(tokenPath)) {
		return { ok: false, reason: 'path' }
	}
	const expected = cdnToken(key, path, {
		countriesAllowed: params.get('token_countries') ?? undefined,
		countriesBlocked: params.get('token_countries_blocked') ?? undefined,
		expires,
		ignoreParams: params.get('token_ignore_params') === 'true',
		query: [...params].filter(([k]) => !/^(token|bcdn_token|expires)$|^token_/.test(k)),
		tokenPath,
		userIp: token.startsWith('HS256-1-') ? userIp : undefined,
	}).token
	const a = Buffer.from(token)
	const b = Buffer.from(expected)
	return a.length === b.length && timingSafeEqual(a, b)
		? { ok: true }
		: { ok: false, reason: 'invalid' }
}
