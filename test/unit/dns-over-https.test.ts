import dns from 'node:dns'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { defined } from '../helpers/defined.js'
import { installDnsOverHttps } from '../helpers/dns-over-https.js'
import { typed } from '../helpers/typed.js'

/**
 * @description Calls dns.lookup the way node:net does (callback style), so the replacement is
 * exercised as in real use.
 */
const lookup = async (hostname: string, options: dns.LookupOptions = {}) =>
	new Promise<dns.LookupAddress | dns.LookupAddress[]>((resolve, reject) => {
		dns.lookup(hostname, options, (err, address, family) => {
			if (err) {
				reject(err)
				return
			}
			resolve(typeof address === 'string' ? { address, family } : address)
		})
	})

/** @description `lookup` for a single address (the default, without `all`). */
const lookupOne = async (hostname: string): Promise<dns.LookupAddress> => {
	const result = await lookup(hostname)
	if (Array.isArray(result)) {
		throw new TypeError(`expected a single address for ${hostname}`)
	}
	return result
}

describe('installDnsOverHttps', () => {
	let server: Server
	let endpoint: string
	const asked: string[] = []

	beforeAll(async () => {
		server = createServer((req, res) => {
			const name = defined(new URL(defined(req.url), 'http://x').searchParams.get('name'), 'name')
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
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve)
		})
		endpoint = `http://127.0.0.1:${typed<AddressInfo>(server.address()).port}/resolve`
	})

	afterAll(
		async () =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
			}),
	)

	it('resolves public names over DoH, keeps local names on the system resolver, and restores dns.lookup', async () => {
		const original = dns.lookup
		const uninstall = installDnsOverHttps(endpoint)
		try {
			await expect(lookup('api.example.test')).resolves.toStrictEqual({
				address: '203.0.113.7',
				family: 4,
			})
			await expect(lookup('api.example.test', { all: true })).resolves.toStrictEqual([
				{ address: '203.0.113.7', family: 4 },
			])
			// The second lookup came from the cache
			expect(asked).toStrictEqual(['api.example.test'])

			const local = await lookupOne('localhost')
			expect(local.address).toMatch(/^(?:127\.0\.0\.1|::1)$/u)
			expect(asked).toStrictEqual(['api.example.test'])
		} finally {
			uninstall()
		}
		expect(dns.lookup).toBe(original)
	})

	it('falls back to the system resolver when DoH has no answer', async () => {
		// A stand-in system resolver: some networks (e.g. proxies with fake-IP DNS) answer every name.
		const real = dns.lookup
		const systemAsked: string[] = []
		dns.lookup = typed<typeof dns.lookup>(
			(hostname: string, _options: unknown, cb: (err: Error | null) => void) => {
				systemAsked.push(hostname)
				cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
			},
		)
		const uninstall = installDnsOverHttps(endpoint)
		try {
			await expect(lookup('missing.example.test')).rejects.toMatchObject({ code: 'ENOTFOUND' })
			expect(asked).toContain('missing.example.test')
			expect(systemAsked).toStrictEqual(['missing.example.test'])
		} finally {
			uninstall()
			dns.lookup = real
		}
	})
})
