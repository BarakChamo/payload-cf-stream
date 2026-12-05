import dns from 'node:dns'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { installDnsOverHttps } from '../helpers/dns-over-https.js'

/**
 * @description Calls dns.lookup the way node:net does (callback style), so the replacement is
 * exercised as in real use.
 */
const lookup = async (hostname: string, options: dns.LookupOptions = {}) =>
	new Promise<dns.LookupAddress | dns.LookupAddress[]>((resolve, reject) => {
		dns.lookup(hostname, options, (err, address, family) =>
			err
				? reject(err)
				: resolve(typeof address === 'string' ? { address, family: family! } : address),
		)
	})

describe('installDnsOverHttps', () => {
	let server: Server
	let endpoint: string
	const asked: string[] = []

	beforeAll(async () => {
		server = createServer((req, res) => {
			const name = new URL(req.url!, 'http://x').searchParams.get('name')!
			asked.push(name)
			res.setHeader('content-type', 'application/dns-json')
			res.end(
				JSON.stringify(
					name === 'api.example.test'
						? {
								Answer: [
									{ data: 'api.cname.test.', type: 5 },
									{ data: '203.0.113.7', TTL: 60, type: 1 },
								],
								Status: 0,
							}
						: { Status: 3 },
				),
			)
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/resolve`
	})

	afterAll(
		async () =>
			new Promise<void>((resolve) =>
				server.close(() => {
					resolve()
				}),
			),
	)

	it('resolves public names over DoH, keeps local names on the system resolver, and restores dns.lookup', async () => {
		const original = dns.lookup
		const uninstall = installDnsOverHttps(endpoint)
		try {
			await expect(lookup('api.example.test')).resolves.toEqual({
				address: '203.0.113.7',
				family: 4,
			})
			await expect(lookup('api.example.test', { all: true })).resolves.toEqual([
				{ address: '203.0.113.7', family: 4 },
			])
			expect(asked).toEqual(['api.example.test']) // The second lookup came from the cache

			expect(((await lookup('localhost')) as dns.LookupAddress).address).toMatch(
				/^(127\.0\.0\.1|::1)$/,
			)
			expect(asked).toEqual(['api.example.test'])
		} finally {
			uninstall()
		}
		expect(dns.lookup).toBe(original)
	})

	it('falls back to the system resolver when DoH has no answer', async () => {
		// A stand-in system resolver: some networks (e.g. proxies with fake-IP DNS) answer every name.
		const real = dns.lookup
		const systemAsked: string[] = []
		dns.lookup = ((hostname: string, _options: unknown, cb: (err: Error | null) => void) => {
			systemAsked.push(hostname)
			cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
		}) as unknown as typeof dns.lookup
		const uninstall = installDnsOverHttps(endpoint)
		try {
			await expect(lookup('missing.example.test')).rejects.toMatchObject({ code: 'ENOTFOUND' })
			expect(asked).toContain('missing.example.test')
			expect(systemAsked).toEqual(['missing.example.test'])
		} finally {
			uninstall()
			dns.lookup = real
		}
	})
})
