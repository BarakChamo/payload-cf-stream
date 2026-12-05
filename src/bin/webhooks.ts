/**
 * @description `payload-video-streaming webhooks`: for every provider configured in the environment, shows the
 * webhook URL to register and how; `--check` tests deployed URLs; `--register cloudflare` registers
 * the URL through Cloudflare's API and prints the secret.
 */
import type { VideoProvider } from '../core/provider.js'
import { videoOptionsFromEnv } from '../env.js'
import { StreamClient } from '../providers/cloudflare/client.js'
import { cloudflareOptionsFromEnv } from '../providers/cloudflare/env.js'
import { errorMessage, isNonEmptyString, isRecord } from '../utils/guards.js'
import { parseWebhooksArgs } from './args.js'

type Env = Record<string, string | undefined>

export interface WebhooksCliIO {
	env?: Env
	error?: (line: string) => void
	fetch?: typeof fetch
	log?: (line: string) => void
}

export interface WebhookCheck {
	ok: boolean
	message: string
}

/** @description `errors[0].message` of a Payload error response, or `''`. */
const firstErrorMessage = (json: unknown): string => {
	const errors = isRecord(json) ? json.errors : undefined
	const first = isRecord(errors) ? errors[0] : undefined
	const message = isRecord(first) ? first.message : undefined
	return typeof message === 'string' ? message : ''
}

/** @description What an unsigned POST to a webhook URL says about it. */
export const interpretWebhookCheck = (status: number, body: string): WebhookCheck => {
	let message = ''
	try {
		message = firstErrorMessage(JSON.parse(body))
	} catch {
		/* Not JSON */
	}
	if (status === 401) {
		return {
			message:
				'reachable, and the secret is configured (unsigned test request refused as expected)',
			ok: true,
		}
	}
	if (status === 404 && /not configured/iu.test(message)) {
		return { message: `reachable, but the server has no webhook secret: ${message}`, ok: false }
	}
	if (status === 404) {
		return {
			message:
				'not found: check the URL, --collection and --api-route, and that the deployed site runs this plugin',
			ok: false,
		}
	}
	if (status === 502 || status === 503 || status === 504) {
		return {
			message: `HTTP ${status}: the URL answers, but no app is serving behind it. Is the site (or the app behind your tunnel) running?`,
			ok: false,
		}
	}
	if (status === 501) {
		return {
			message: `this provider doesn't support webhooks${message ? `: ${message}` : ''}`,
			ok: false,
		}
	}
	return { message: `unexpected HTTP ${status}${message ? `: ${message}` : ''}`, ok: false }
}

type Log = (line: string) => void

interface RunContext {
	doFetch: typeof fetch
	env: Env
	error: Log
	log: Log
	options: ReturnType<typeof parseWebhooksArgs>
	urlFor: (provider: VideoProvider) => string
}

/**
 * @description `--register <provider>`: registers the URL through the provider's API (Cloudflare
 * only).
 */
const registerWebhook = async (
	ctx: RunContext,
	providers: VideoProvider[],
	providerId: string,
): Promise<number> => {
	const { error, log, options, urlFor } = ctx
	const provider = providers.find((p) => p.id === providerId)
	if (!provider) {
		error(
			`No provider "${providerId}" in the environment. Configured: ${providers.map((p) => p.id).join(', ')}`,
		)
		return 1
	}
	if (provider.webhookSetup?.apiRegistration !== true || provider.id !== 'cloudflare') {
		error(`${provider.label} webhooks are registered in its dashboard, not through the API:`)
		for (const [i, step] of (provider.webhookSetup?.steps ?? []).entries()) {
			error(`  ${i + 1}. ${step.replaceAll('{url}', urlFor(provider))}`)
		}
		return 1
	}
	const cf = cloudflareOptionsFromEnv(ctx.env)
	if (cf === null) {
		// Unreachable: the Cloudflare provider was built from these same variables.
		throw new Error('Cloudflare credentials disappeared from the environment')
	}
	const client = new StreamClient({
		accountId: cf.accountId,
		apiBaseUrl: cf.apiBaseUrl,
		apiToken: cf.apiToken,
		fetch: ctx.doFetch,
	})
	const url = urlFor(provider)
	const existing = await client.getWebhook()
	if (
		isNonEmptyString(existing?.notificationUrl) &&
		existing.notificationUrl !== url &&
		!options.force
	) {
		error(`This Cloudflare account already sends its webhook to ${existing.notificationUrl}.`)
		error('Each account has one webhook URL. Pass --force to replace it.')
		return 1
	}
	const webhook = await client.setWebhook(url)
	log(`Registered ${url} as the Cloudflare Stream webhook.`)
	log('Set this secret where your app runs (it replaces any previous one):')
	log(`CLOUDFLARE_STREAM_WEBHOOK_SECRET=${webhook.secret}`)
	return 0
}

/**
 * @description `--check`: POSTs an unsigned request to the URL and logs the verdict. Returns
 * whether it passed.
 */
const checkWebhookUrl = async (ctx: RunContext, url: string): Promise<boolean> => {
	try {
		const res = await ctx.doFetch(url, {
			body: '{}',
			headers: { 'content-type': 'application/json' },
			method: 'POST',
		})
		const check = interpretWebhookCheck(res.status, await res.text())
		ctx.log(`  Check:  ${check.ok ? 'OK' : 'PROBLEM'}: ${check.message}`)
		return check.ok
	} catch (error_) {
		ctx.log(`  Check:  PROBLEM: unreachable (${errorMessage(error_)})`)
		return false
	}
}

/**
 * @description Logs one provider's webhook URL, secret and setup steps (and checks it). Returns
 * whether it passed.
 */
const describeProvider = async (ctx: RunContext, provider: VideoProvider): Promise<boolean> => {
	const { log } = ctx
	const url = ctx.urlFor(provider)
	log(`${provider.label} (${provider.id})`)
	if (!provider.capabilities.webhooks) {
		log("  This provider doesn't send webhooks. Use syncPendingTask to keep videos up to date.")
		return true
	}
	log(`  URL:    ${url}`)
	const setup = provider.webhookSetup
	if (setup) {
		log(
			`  Secret: ${setup.secret}, ${provider.webhook ? 'set in this environment' : 'NOT set in this environment'}`,
		)
		log(`          Its value: ${setup.secretLocation}`)
		for (const [i, step] of setup.steps.entries()) {
			log(`  ${i + 1}. ${step.replaceAll('{url}', url)}`)
		}
	} else {
		log(`  Secret: ${provider.webhook ? 'configured' : 'not configured'}`)
	}
	const ok = ctx.options.check ? await checkWebhookUrl(ctx, url) : true
	log('')
	return ok
}

/**
 * @description Parses the arguments and builds the providers from the environment; `undefined`
 * after reporting an error.
 */
const prepare = (
	argv: string[],
	env: Env,
	error: Log,
): undefined | { options: ReturnType<typeof parseWebhooksArgs>; providers: VideoProvider[] } => {
	let options: ReturnType<typeof parseWebhooksArgs>
	try {
		options = parseWebhooksArgs(argv, env)
	} catch (error_) {
		error(errorMessage(error_))
		return undefined
	}
	let providers: VideoProvider[]
	try {
		providers = videoOptionsFromEnv({}, env).providers
	} catch (error_) {
		error(errorMessage(error_))
		return undefined
	}
	if (providers.length === 0) {
		error(
			'No provider credentials in the environment (CLOUDFLARE_*, MUX_* or BUNNY_* variables). Run this where your app runs, or load its .env first.',
		)
		return undefined
	}
	return { options, providers }
}

export const runWebhooks = async (argv: string[], io: WebhooksCliIO = {}): Promise<number> => {
	const env = io.env ?? process.env
	const log = io.log ?? ((line: string) => process.stdout.write(`${line}\n`))
	const error = io.error ?? ((line: string) => process.stderr.write(`${line}\n`))
	const ready = prepare(argv, env, error)
	if (ready === undefined) {
		return 1
	}
	const { options, providers } = ready
	const base = options.url ?? '<your site>'
	const ctx: RunContext = {
		doFetch: io.fetch ?? fetch,
		env,
		error,
		log,
		options,
		urlFor: (provider) => `${base}${options.apiRoute}/${options.collection}/webhook/${provider.id}`,
	}

	if (isNonEmptyString(options.register)) {
		return registerWebhook(ctx, providers, options.register)
	}

	let failed = false
	for (const provider of providers) {
		const ok = await describeProvider(ctx, provider)
		failed ||= !ok
	}
	if (!isNonEmptyString(options.url)) {
		log('Pass --url https://your-site.com (or set VIDEO_SITE_URL) to print complete URLs.')
	}
	log(
		'Providers must reach your site: in development, expose it with a tunnel, e.g. `cloudflared tunnel --url http://localhost:3000`.',
	)
	return failed ? 1 : 0
}
