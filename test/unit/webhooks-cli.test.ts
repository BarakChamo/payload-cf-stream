import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseWebhooksArgs } from '../../src/bin/args.js'
import { interpretWebhookCheck, runWebhooks } from '../../src/bin/webhooks.js'
import { FakeCloudflareStream } from '../../src/testing/cloudflare.js'

const MUX_ENV = { MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 'secret' }

const run = async (
	argv: string[],
	env: Record<string, string | undefined>,
	fetchImpl?: typeof fetch,
) => {
	const out: string[] = []
	const err: string[] = []
	const code = await runWebhooks(argv, {
		env,
		error: (l) => err.push(l),
		fetch: fetchImpl,
		log: (l) => out.push(l),
	})
	return { code, err: err.join('\n'), out: out.join('\n') }
}

describe('webhooks CLI arguments', () => {
	it('reads the site URL from flags or the environment', () => {
		expect(parseWebhooksArgs([])).toEqual({
			apiRoute: '/api',
			check: false,
			collection: 'videos',
			force: false,
			register: undefined,
			url: undefined,
		})
		expect(parseWebhooksArgs([], { PAYLOAD_PUBLIC_SERVER_URL: 'https://a.example/' }).url).toBe(
			'https://a.example',
		)
		expect(
			parseWebhooksArgs(['--url', 'https://b.example'], { VIDEO_SITE_URL: 'https://a.example' })
				.url,
		).toBe('https://b.example')
		expect(parseWebhooksArgs(['--api-route', 'cms/api/', '--collection', 'clips']).apiRoute).toBe(
			'/cms/api',
		)
	})

	it('rejects bad URLs, and --check or --register without one', () => {
		expect(() => parseWebhooksArgs(['--url', 'example.com'])).toThrow(/public URL/)
		expect(() => parseWebhooksArgs(['--url', 'ftp://example.com'])).toThrow(/http/)
		expect(() => parseWebhooksArgs(['--check'])).toThrow(/--check needs/)
		expect(() => parseWebhooksArgs(['--register', 'cloudflare'])).toThrow(/--register needs/)
	})
})

describe('webhook checks', () => {
	it('explains what an unsigned test request says about the endpoint', () => {
		expect(interpretWebhookCheck(401, '{}').ok).toBe(true)
		expect(
			interpretWebhookCheck(
				404,
				JSON.stringify({ errors: [{ message: 'Webhooks are not configured for Mux.' }] }),
			).message,
		).toMatch(/no webhook secret/)
		expect(interpretWebhookCheck(404, 'Not found').message).toMatch(/--collection/)
		expect(interpretWebhookCheck(502, '').message).toMatch(/no app is serving/)
		expect(interpretWebhookCheck(500, '').ok).toBe(false)
	})
})

describe('webhooks command', () => {
	let fake: FakeCloudflareStream
	let cfEnv: Record<string, string>

	beforeAll(async () => {
		fake = await new FakeCloudflareStream().start()
		const o = fake.providerOptions
		cfEnv = {
			CLOUDFLARE_ACCOUNT_ID: o.accountId,
			CLOUDFLARE_STREAM_API_BASE_URL: o.apiBaseUrl!,
			CLOUDFLARE_STREAM_API_TOKEN: o.apiToken,
		}
	})
	afterAll(async () => {
		await fake?.stop()
	})

	it('fails clearly without provider credentials', async () => {
		const { code, err } = await run([], {})
		expect(code).toBe(1)
		expect(err).toMatch(/No provider credentials/)
	})

	it('prints the URL, the secret to set and the steps for each provider', async () => {
		const { code, out } = await run(['--url', 'https://example.com'], { ...MUX_ENV, ...cfEnv })
		expect(code).toBe(0)
		expect(out).toContain('URL:    https://example.com/api/videos/webhook/mux')
		expect(out).toContain('MUX_WEBHOOK_SECRET (`webhook.secret`), NOT set in this environment')
		expect(out).toContain(
			'Create a webhook with the URL https://example.com/api/videos/webhook/mux',
		)
		expect(out).toContain('URL:    https://example.com/api/videos/webhook/cloudflare')
		const withSecret = await run([], { ...MUX_ENV, MUX_WEBHOOK_SECRET: 's' })
		expect(withSecret.out).toContain('set in this environment')
		expect(withSecret.out).toContain('<your site>/api/videos/webhook/mux')
		expect(withSecret.out).toContain('Pass --url')
	})

	it('checks deployed endpoints', async () => {
		const responses: Record<string, Response> = {
			'https://example.com/api/videos/webhook/mux': new Response('{}', { status: 401 }),
		}
		const fetchStub = (async (url: string) =>
			responses[url] ?? new Response('', { status: 502 })) as unknown as typeof fetch
		const ok = await run(
			['--url', 'https://example.com', '--check'],
			{ ...MUX_ENV, MUX_WEBHOOK_SECRET: 's' },
			fetchStub,
		)
		expect(ok.code).toBe(0)
		expect(ok.out).toContain('Check:  OK')
		const down = await run(['--url', 'https://down.example', '--check'], MUX_ENV, fetchStub)
		expect(down.code).toBe(1)
		expect(down.out).toContain('Check:  PROBLEM')
		const unreachable = await run(['--url', 'https://x.example', '--check'], MUX_ENV, (async () => {
			throw new Error('getaddrinfo ENOTFOUND')
		}) as unknown as typeof fetch)
		expect(unreachable.out).toMatch(/unreachable \(getaddrinfo ENOTFOUND\)/)
	})

	it('registers the Cloudflare webhook, and refuses to replace another URL without --force', async () => {
		const first = await run(['--url', 'https://example.com', '--register', 'cloudflare'], cfEnv)
		expect(first.code).toBe(0)
		expect(fake.webhook).toMatchObject({
			notificationUrl: 'https://example.com/api/videos/webhook/cloudflare',
		})
		expect(first.out).toContain(`CLOUDFLARE_STREAM_WEBHOOK_SECRET=${fake.webhook!.secret}`)

		const other = await run(['--url', 'https://other.example', '--register', 'cloudflare'], cfEnv)
		expect(other.code).toBe(1)
		expect(other.err).toMatch(/already sends its webhook to https:\/\/example.com/)
		expect(fake.webhook!.notificationUrl).toContain('https://example.com')

		const forced = await run(
			['--url', 'https://other.example', '--register', 'cloudflare', '--force'],
			cfEnv,
		)
		expect(forced.code).toBe(0)
		expect(fake.webhook!.notificationUrl).toBe(
			'https://other.example/api/videos/webhook/cloudflare',
		)
	})

	it('explains that Mux webhooks are registered in the dashboard', async () => {
		const { code, err } = await run(['--url', 'https://example.com', '--register', 'mux'], MUX_ENV)
		expect(code).toBe(1)
		expect(err).toMatch(/registered in its dashboard/)
		expect(err).toContain('Settings → Webhooks')
	})
})
