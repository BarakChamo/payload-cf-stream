/**
 * `payload-video-streaming webhooks`: for every provider configured in the environment, shows the
 * webhook URL to register and how; `--check` tests deployed URLs; `--register cloudflare` registers
 * the URL through Cloudflare's API and prints the secret.
 */
import type { VideoProvider } from '../core/provider.js'

import { videoOptionsFromEnv } from '../env.js'
import { StreamClient } from '../providers/cloudflare/client.js'
import { cloudflareOptionsFromEnv } from '../providers/cloudflare/env.js'
import { parseWebhooksArgs } from './args.js'

type Env = Record<string, string | undefined>

export type WebhooksCliIO = {
  env?: Env
  error?: (line: string) => void
  fetch?: typeof fetch
  log?: (line: string) => void
}

export type WebhookCheck = { ok: boolean; message: string }

/** What an unsigned POST to a webhook URL says about it. */
export const interpretWebhookCheck = (status: number, body: string): WebhookCheck => {
  let message = ''
  try {
    message = (JSON.parse(body) as { errors?: { message?: string }[] }).errors?.[0]?.message ?? ''
  } catch {
    /* not JSON */
  }
  if (status === 401) {
    return { message: 'reachable, and the secret is configured (unsigned test request refused as expected)', ok: true }
  }
  if (status === 404 && /not configured/i.test(message)) {
    return { message: `reachable, but the server has no webhook secret: ${message}`, ok: false }
  }
  if (status === 404) {
    return {
      message: 'not found: check the URL, --collection and --api-route, and that the deployed site runs this plugin',
      ok: false,
    }
  }
  if (status === 502 || status === 503 || status === 504) {
    return { message: `HTTP ${status}: the URL answers, but no app is serving behind it. Is the site (or the app behind your tunnel) running?`, ok: false }
  }
  if (status === 501) {
    return { message: `this provider doesn't support webhooks${message ? `: ${message}` : ''}`, ok: false }
  }
  return { message: `unexpected HTTP ${status}${message ? `: ${message}` : ''}`, ok: false }
}

export const runWebhooks = async (argv: string[], io: WebhooksCliIO = {}): Promise<number> => {
  const env = io.env ?? process.env
  const log = io.log ?? ((line: string) => process.stdout.write(`${line}\n`))
  const error = io.error ?? ((line: string) => process.stderr.write(`${line}\n`))
  const doFetch = io.fetch ?? fetch

  let options: ReturnType<typeof parseWebhooksArgs>
  try {
    options = parseWebhooksArgs(argv, env)
  } catch (err) {
    error((err as Error).message)
    return 1
  }

  let providers: VideoProvider[]
  try {
    providers = videoOptionsFromEnv({}, env).providers
  } catch (err) {
    error((err as Error).message)
    return 1
  }
  if (providers.length === 0) {
    error('No provider credentials in the environment (CLOUDFLARE_*, MUX_* or BUNNY_* variables). Run this where your app runs, or load its .env first.')
    return 1
  }

  const base = options.url ?? '<your site>'
  const urlFor = (provider: VideoProvider) => `${base}${options.apiRoute}/${options.collection}/webhook/${provider.id}`

  if (options.register) {
    const provider = providers.find((p) => p.id === options.register)
    if (!provider) {
      error(`No provider "${options.register}" in the environment. Configured: ${providers.map((p) => p.id).join(', ')}`)
      return 1
    }
    if (!provider.webhookSetup?.apiRegistration || provider.id !== 'cloudflare') {
      error(`${provider.label} webhooks are registered in its dashboard, not through the API:`)
      provider.webhookSetup?.steps.forEach((step, i) => error(`  ${i + 1}. ${step.replaceAll('{url}', urlFor(provider))}`))
      return 1
    }
    const cf = cloudflareOptionsFromEnv(env)!
    const client = new StreamClient({ accountId: cf.accountId, apiBaseUrl: cf.apiBaseUrl, apiToken: cf.apiToken, fetch: doFetch })
    const url = urlFor(provider)
    const existing = await client.getWebhook()
    if (existing?.notificationUrl && existing.notificationUrl !== url && !options.force) {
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

  let failed = false
  for (const provider of providers) {
    const url = urlFor(provider)
    log(`${provider.label} (${provider.id})`)
    if (!provider.capabilities.webhooks) {
      log("  This provider doesn't send webhooks. Use syncPendingTask to keep videos up to date.")
      continue
    }
    log(`  URL:    ${url}`)
    const setup = provider.webhookSetup
    if (setup) {
      log(`  Secret: ${setup.secret}, ${provider.webhook ? 'set in this environment' : 'NOT set in this environment'}`)
      log(`          Its value: ${setup.secretLocation}`)
      setup.steps.forEach((step, i) => log(`  ${i + 1}. ${step.replaceAll('{url}', url)}`))
    } else {
      log(`  Secret: ${provider.webhook ? 'configured' : 'not configured'}`)
    }
    if (options.check) {
      try {
        const res = await doFetch(url, { body: '{}', headers: { 'content-type': 'application/json' }, method: 'POST' })
        const check = interpretWebhookCheck(res.status, await res.text())
        log(`  Check:  ${check.ok ? 'OK' : 'PROBLEM'}: ${check.message}`)
        failed ||= !check.ok
      } catch (err) {
        log(`  Check:  PROBLEM: unreachable (${(err as Error).message})`)
        failed = true
      }
    }
    log('')
  }
  if (!options.url) {
    log('Pass --url https://your-site.com (or set VIDEO_SITE_URL) to print complete URLs.')
  }
  log('Providers must reach your site: in development, expose it with a tunnel, e.g. `cloudflared tunnel --url http://localhost:3000`.')
  return failed ? 1 : 0
}
