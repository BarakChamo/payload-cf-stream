/** @description Argument parsing for the CLIs, kept free of side effects so it can be unit tested. */
import { parseArgs } from 'node:util'

import { FAKE_PROVIDER_IDS, isFakeProviderId } from '../testing/index.js'
import type { FakeProviderId } from '../testing/index.js'
import { isNonEmptyString } from '../utils/guards.js'

export interface FakeCliOptions {
	delayMs: number
	hlsFixtureDir?: string
	port: number
	provider: FakeProviderId
	publicUrl?: string
}

/**
 * @description Options for `payload-video-streaming-fake` (and `payload-video-streaming fake`). Flags win over
 * environment variables: `VIDEO_PROVIDER`, `VIDEO_FAKE_PORT` (or `PORT`), `VIDEO_FAKE_DELAY_MS`,
 * `VIDEO_FAKE_PUBLIC_URL`, `VIDEO_FAKE_HLS_DIR`.
 */
export const parseFakeArgs = (
	argv: string[],
	env: Record<string, string | undefined> = {},
): FakeCliOptions => {
	const { values } = parseArgs({
		args: argv,
		options: {
			delay: { type: 'string' },
			'hls-fixture': { type: 'string' },
			port: { type: 'string' },
			provider: { type: 'string' },
			'public-url': { type: 'string' },
		},
		strict: true,
	})
	const provider = values.provider ?? env.VIDEO_PROVIDER ?? 'cloudflare'
	if (!isFakeProviderId(provider)) {
		throw new Error(`Unknown provider "${provider}". Available: ${FAKE_PROVIDER_IDS.join(', ')}`)
	}
	const port = Number(values.port ?? env.VIDEO_FAKE_PORT ?? env.PORT ?? 4870)
	const delayMs = Number(values.delay ?? env.VIDEO_FAKE_DELAY_MS ?? 1500)
	if (!Number.isInteger(port) || port < 0 || port > 65_535) {
		throw new Error(`Invalid port "${values.port ?? env.VIDEO_FAKE_PORT ?? env.PORT}"`)
	}
	if (!(delayMs >= 0)) {
		throw new Error('--delay must be a number of milliseconds')
	}
	return {
		delayMs,
		hlsFixtureDir: values['hls-fixture'] ?? env.VIDEO_FAKE_HLS_DIR ?? undefined,
		port,
		provider,
		publicUrl: values['public-url'] ?? env.VIDEO_FAKE_PUBLIC_URL ?? undefined,
	}
}

export interface MigrateCliOptions {
	config?: string
	dryRun: boolean
	from: string
	provider: string
	to?: string
}

/** @description Options for `payload-video-streaming migrate-cf-stream`. */
export const parseMigrateArgs = (argv: string[]): MigrateCliOptions => {
	const { values } = parseArgs({
		args: argv,
		options: {
			config: { type: 'string' },
			'dry-run': { type: 'boolean' },
			from: { type: 'string' },
			provider: { type: 'string' },
			to: { type: 'string' },
		},
		strict: true,
	})
	return {
		config: values.config,
		dryRun: Boolean(values['dry-run']),
		from: values.from ?? 'cf-stream-videos',
		provider: values.provider ?? 'cloudflare',
		to: values.to,
	}
}

export interface OrphansCliOptions {
	/** @description `null`: every creator (`--all-creators`); undefined: the plugin's default. */
	creator?: null | string
	config?: string
	delete: boolean
	json: boolean
	olderThanDays?: number
	provider?: string
}

/** @description Options for `payload-video-streaming orphans`. */
export const parseOrphansArgs = (argv: string[]): OrphansCliOptions => {
	const { values } = parseArgs({
		args: argv,
		options: {
			'all-creators': { type: 'boolean' },
			config: { type: 'string' },
			creator: { type: 'string' },
			delete: { type: 'boolean' },
			json: { type: 'boolean' },
			'older-than': { type: 'string' },
			provider: { type: 'string' },
		},
		strict: true,
	})
	if (values['all-creators'] === true && values.creator !== undefined) {
		throw new Error('Pass either --creator or --all-creators, not both')
	}
	if (values.creator !== undefined && !values.creator.trim()) {
		throw new Error('--creator needs a value')
	}
	let olderThanDays: number | undefined
	if (values['older-than'] !== undefined) {
		olderThanDays = Number(values['older-than'])
		if (
			values['older-than'].trim() === '' ||
			!(Number.isFinite(olderThanDays) && olderThanDays >= 0)
		) {
			throw new Error(
				`--older-than must be a number of days, 0 or more (got "${values['older-than']}")`,
			)
		}
	}
	return {
		config: values.config,
		creator: values['all-creators'] === true ? null : values.creator,
		delete: Boolean(values.delete),
		json: Boolean(values.json),
		olderThanDays,
		provider: values.provider,
	}
}

export interface WebhooksCliOptions {
	apiRoute: string
	check: boolean
	collection: string
	force: boolean
	register?: string
	url?: string
}

/**
 * @description Options for `payload-video-streaming webhooks`. The site URL falls back to `VIDEO_SITE_URL`,
 * `PAYLOAD_PUBLIC_SERVER_URL`, `NEXT_PUBLIC_SERVER_URL` and `SERVER_URL`.
 */
export const parseWebhooksArgs = (
	argv: string[],
	env: Record<string, string | undefined> = {},
): WebhooksCliOptions => {
	const { values } = parseArgs({
		args: argv,
		options: {
			'api-route': { type: 'string' },
			check: { type: 'boolean' },
			collection: { type: 'string' },
			force: { type: 'boolean' },
			register: { type: 'string' },
			url: { type: 'string' },
		},
		strict: true,
	})
	const url =
		values.url ??
		env.VIDEO_SITE_URL ??
		env.PAYLOAD_PUBLIC_SERVER_URL ??
		env.NEXT_PUBLIC_SERVER_URL ??
		env.SERVER_URL
	if (url !== undefined) {
		let parsed: URL
		try {
			parsed = new URL(url)
		} catch {
			throw new Error(
				`--url must be your site's public URL, e.g. https://example.com (got "${url}")`,
			)
		}
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			throw new Error('--url must be an http(s) URL')
		}
	}
	if ((isNonEmptyString(values.register) || values.check === true) && !isNonEmptyString(url)) {
		throw new Error(
			`--${isNonEmptyString(values.register) ? 'register' : 'check'} needs your site's public URL: --url https://example.com`,
		)
	}
	const apiRoute = `/${(values['api-route'] ?? '/api').replaceAll(/^\/+|\/+$/gu, '')}`
	return {
		apiRoute,
		check: Boolean(values.check),
		collection: values.collection ?? 'videos',
		force: Boolean(values.force),
		register: values.register,
		url: url?.replace(/\/+$/u, ''),
	}
}

export const CLI_USAGE = `Usage: payload-video-streaming <command> [options]

Commands:
  webhooks            Show the webhook URL to register for each provider in the environment, and how
      --url <url>       Your site's public URL (default: VIDEO_SITE_URL, PAYLOAD_PUBLIC_SERVER_URL,
                        NEXT_PUBLIC_SERVER_URL or SERVER_URL)
      --check           Check that each webhook URL is reachable and has its secret configured
      --register <id>   Register the URL through the provider's API (cloudflare) and print the secret
      --force           With --register: replace a different URL that is already registered
      --collection <slug>  The videos collection (default: videos)
      --api-route <path>   Payload's API route (default: /api)
  orphans             List provider videos no document references (a dry run); --delete deletes them
      --delete          Delete the orphans listed (default: only list them)
      --older-than <days>  Skip videos newer than this (default: orphans.olderThanDays, 7)
      --creator <value>    Only videos with this creator (default: orphans.creator)
      --all-creators    Consider every video in the account, whoever created it
      --provider <id>   Only this provider (default: all)
      --config <path>   Payload config (default: PAYLOAD_CONFIG_PATH or Payload's usual locations)
      --json            Print the result as JSON
  migrate-cf-stream   Migrate payload-cf-stream documents to the payload-video-streaming schema
      --from <slug>     The old collection (default: cf-stream-videos)
      --to <slug>       The new collection (default: the plugin's; same as --from to migrate in place)
      --provider <id>   Provider id written on each document (default: cloudflare)
      --config <path>   Payload config (default: PAYLOAD_CONFIG_PATH or Payload's usual locations)
      --dry-run         Count what would change without writing
  fake                Run an in-memory fake provider for local development
      --provider <id>   ${FAKE_PROVIDER_IDS.join(' | ')} (default: cloudflare)
      --port <n>        Port (default: 4870; 0 picks a free one)
      --delay <ms>      Processing time of uploaded videos (default: 1500)
      --hls-fixture <dir>  Serve a real HLS rendition for ready videos
      --public-url <url>   Public base URL, e.g. behind a local proxy
`
