/**
 * @description Opt-in DNS-over-HTTPS for live tests and real-provider E2E runs
 * (`VIDEO_LIVE_DNS_OVER_HTTPS=true`).
 *
 * Some networks answer DNS for provider hosts with fake or poisoned addresses (fake-IP proxies,
 * filtering resolvers), so connections hang although the provider is reachable by its real IP.
 * This replaces `dns.lookup`, which `fetch`, `node:https` and tus-js-client all use, with a
 * resolver that asks a DoH server instead. Local names and IP literals keep the system resolver,
 * and so does every name when the DoH server can't be reached. Nothing outside the test process
 * changes.
 *
 * Plain Node runs this file directly, so other processes can preload it: `NODE_OPTIONS="--import
 * ./test/helpers/dns-over-https.ts"` (playwright.config.ts does this for the dev server, and maps
 * the provider's hosts for Chromium with `--host-resolver-rules`).
 *
 * `VIDEO_LIVE_DNS_OVER_HTTPS_URL` picks the server (a JSON DoH endpoint; default Google's).
 */
import dns from 'node:dns'
import type { LookupAddress, LookupOptions } from 'node:dns'
import { isIP } from 'node:net'

type Callback = (
	err: NodeJS.ErrnoException | null,
	address: LookupAddress[] | string,
	family?: number,
) => void
interface Answer {
	data: string
	type: number
}
interface DohResponse {
	Answer?: (Answer & { TTL?: number })[]
	Status: number
}

const LOCAL = /(?:^localhost$|\.localhost$|\.local$|\.internal$|\.ts\.net$|^[^.]+$)/iu
const DEFAULT_ENDPOINT = 'https://dns.google/resolve'

export const dnsOverHttpsEnabled = (
	env: Record<string, string | undefined> = process.env,
): boolean =>
	['1', 'on', 'true', 'yes'].includes((env.VIDEO_LIVE_DNS_OVER_HTTPS ?? '').toLowerCase())

const isDohResponse = (value: unknown): value is DohResponse =>
	typeof value === 'object' && value !== null && 'Status' in value

const toLookupOptions = (options: Callback | LookupOptions | number): LookupOptions => {
	if (typeof options === 'object') {
		return options
	}
	return typeof options === 'number' ? { family: options } : {}
}

/** @description IPv4 addresses for `hostname` from a JSON DNS-over-HTTPS endpoint. */
export const resolveOverHttps = async (
	hostname: string,
	endpoint = DEFAULT_ENDPOINT,
): Promise<{ addresses: string[]; ttl: number }> => {
	const url = `${endpoint}?name=${encodeURIComponent(hostname)}&type=A`
	const res = await fetch(url, {
		headers: { accept: 'application/dns-json' },
		signal: AbortSignal.timeout(5000),
	})
	const body: unknown = await res.json()
	if (!isDohResponse(body)) {
		throw new Error(`DoH: unexpected response for ${hostname}`)
	}
	const answers = (body.Answer ?? []).filter((a) => a.type === 1)
	if (body.Status !== 0 || answers.length === 0) {
		throw new Error(`DoH: no A record for ${hostname} (status ${body.Status})`)
	}
	return {
		addresses: answers.map((a) => a.data),
		ttl: Math.min(...answers.map((a) => a.TTL ?? 60)),
	}
}

export const installDnsOverHttps = (endpoint = DEFAULT_ENDPOINT): (() => void) => {
	const systemLookup = dns.lookup
	const dohHost = new URL(endpoint).hostname
	const cache = new Map<string, { addresses: string[]; expires: number }>()

	const resolve = async (hostname: string): Promise<string[]> => {
		const cached = cache.get(hostname)
		if (cached && cached.expires > Date.now()) {
			return cached.addresses
		}
		const { addresses, ttl } = await resolveOverHttps(hostname, endpoint)
		cache.set(hostname, { addresses, expires: Date.now() + Math.max(ttl, 30) * 1000 })
		return addresses
	}

	const lookup = function lookup(
		this: unknown,
		hostname: string,
		options: Callback | LookupOptions | number,
		callback?: Callback,
	) {
		const cb = typeof options === 'function' ? options : callback
		if (cb === undefined) {
			throw new TypeError('dns.lookup needs a callback')
		}
		const opts = toLookupOptions(options)
		const fallback = () => {
			Reflect.apply(systemLookup, this, [hostname, opts, cb])
		}
		if (isIP(hostname) || LOCAL.test(hostname) || hostname === dohHost || opts.family === 6) {
			fallback()
			return
		}
		resolve(hostname).then((addresses) => {
			const [first] = addresses
			if (opts.all === true) {
				cb(
					null,
					addresses.map((address) => ({ address, family: 4 })),
				)
				return
			}
			if (first !== undefined) {
				cb(null, first, 4)
				return
			}
			// Unreachable (resolveOverHttps never returns an empty list), but stay safe.
			fallback()
		}, fallback)
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one implementation cannot spell out dns.lookup's overloads; it handles every call shape they allow
	dns.lookup = lookup as typeof dns.lookup
	return () => {
		dns.lookup = systemLookup
	}
}

if (dnsOverHttpsEnabled()) {
	const endpoint = process.env.VIDEO_LIVE_DNS_OVER_HTTPS_URL
	installDnsOverHttps(endpoint === '' ? undefined : endpoint)
}
