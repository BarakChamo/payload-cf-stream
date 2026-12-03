/**
 * Opt-in DNS-over-HTTPS for live tests (`VIDEO_LIVE_DNS_OVER_HTTPS=true`).
 *
 * Some networks answer DNS for provider hosts with fake or poisoned addresses (fake-IP proxies,
 * filtering resolvers), so connections hang although the provider is reachable by its real IP.
 * This replaces `dns.lookup`, which `fetch`, `node:https` and tus-js-client all use, with a
 * resolver that asks a DoH server instead. Local names and IP literals keep the system resolver,
 * and so does every name when the DoH server can't be reached. Nothing outside the test process
 * changes.
 *
 * `VIDEO_LIVE_DNS_OVER_HTTPS_URL` picks the server (a JSON DoH endpoint; default Google's).
 */
import dns, { type LookupAddress, type LookupOptions } from 'node:dns'
import { isIP } from 'node:net'

type Callback = (err: NodeJS.ErrnoException | null, address: LookupAddress[] | string, family?: number) => void
type Answer = { data: string; type: number }

const LOCAL = /(^localhost$|\.localhost$|\.local$|\.internal$|\.ts\.net$|^[^.]+$)/i

export const installDnsOverHttps = (endpoint = 'https://dns.google/resolve'): (() => void) => {
  const systemLookup = dns.lookup
  const dohHost = new URL(endpoint).hostname
  const cache = new Map<string, { addresses: string[]; expires: number }>()

  const resolve = async (hostname: string): Promise<string[]> => {
    const cached = cache.get(hostname)
    if (cached && cached.expires > Date.now()) {
      return cached.addresses
    }
    const url = `${endpoint}?name=${encodeURIComponent(hostname)}&type=A`
    const res = await fetch(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5000) })
    const body = (await res.json()) as { Answer?: (Answer & { TTL?: number })[]; Status: number }
    const answers = (body.Answer ?? []).filter((a) => a.type === 1)
    if (body.Status !== 0 || answers.length === 0) {
      throw new Error(`DoH: no A record for ${hostname} (status ${body.Status})`)
    }
    const ttl = Math.min(...answers.map((a) => a.TTL ?? 60))
    const addresses = answers.map((a) => a.data)
    cache.set(hostname, { addresses, expires: Date.now() + Math.max(ttl, 30) * 1000 })
    return addresses
  }

  const lookup = function (this: unknown, hostname: string, options: Callback | LookupOptions | number, callback?: Callback) {
    const cb = (typeof options === 'function' ? options : callback) as Callback
    const opts: LookupOptions = typeof options === 'object' ? options : typeof options === 'number' ? { family: options } : {}
    const fallback = () => (systemLookup as (...args: unknown[]) => void).call(this, hostname, opts, cb)
    if (isIP(hostname) || LOCAL.test(hostname) || hostname === dohHost || opts.family === 6) {
      return fallback()
    }
    resolve(hostname).then(
      (addresses) =>
        opts.all
          ? cb(null, addresses.map((address) => ({ address, family: 4 })))
          : cb(null, addresses[0]!, 4),
      fallback,
    )
  }

  dns.lookup = lookup as typeof dns.lookup
  return () => {
    dns.lookup = systemLookup
  }
}

if (['1', 'on', 'true', 'yes'].includes((process.env.VIDEO_LIVE_DNS_OVER_HTTPS ?? '').toLowerCase())) {
  installDnsOverHttps(process.env.VIDEO_LIVE_DNS_OVER_HTTPS_URL || undefined)
}
