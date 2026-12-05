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

const LOCAL = /(^localhost$|\.localhost$|\.local$|\.internal$|\.ts\.net$|^[^.]+$)/i
const DEFAULT_ENDPOINT = 'https://dns.google/resolve'

export const dnsOverHttpsEnabled = (
	env: Record<string, string | undefined> = process.env,
): boolean =>
	['1', 'on', 'true', 'yes'].includes((env.VIDEO_LIVE_DNS_OVER_HTTPS ?? '').toLowerCase())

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
	const body = (await res.json()) as { Answer?: (Answer & { TTL?: number })[]; Status: number }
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
		const cb = (typeof options === 'function' ? options : callback) as Callback
		const opts: LookupOptions =
			typeof options === 'object' ? options : typeof options === 'number' ? { family: options } : {}
		const fallback = () => {
			;(systemLookup as (...args: unknown[]) => void).call(this, hostname, opts, cb)
		}
		if (isIP(hostname) || LOCAL.test(hostname) || hostname === dohHost || opts.family === 6) {
			fallback()
			return
		}
		resolve(hostname).then((addresses) => {
			opts.all
				? cb(
						null,
						addresses.map((address) => ({ address, family: 4 })),
					)
				: cb(null, addresses[0]!, 4)
		}, fallback)
	}

	dns.lookup = lookup as typeof dns.lookup
	return () => {
		dns.lookup = systemLookup
	}
}

if (dnsOverHttpsEnabled()) {
	installDnsOverHttps(process.env.VIDEO_LIVE_DNS_OVER_HTTPS_URL || undefined)
}
