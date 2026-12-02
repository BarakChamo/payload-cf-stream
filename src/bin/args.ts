/** Argument parsing for the CLIs, kept free of side effects so it can be unit tested. */
import { parseArgs } from 'node:util'

import { FAKE_PROVIDER_IDS, type FakeProviderId, isFakeProviderId } from '../testing/index.js'

export type FakeCliOptions = {
  delayMs: number
  hlsFixtureDir?: string
  port: number
  provider: FakeProviderId
  publicUrl?: string
}

/**
 * Options for `payload-video-streaming-fake` (and `payload-video-streaming fake`). Flags win over
 * environment variables: `VIDEO_PROVIDER`, `VIDEO_FAKE_PORT` (or `PORT`), `VIDEO_FAKE_DELAY_MS`,
 * `VIDEO_FAKE_PUBLIC_URL`, `VIDEO_FAKE_HLS_DIR`.
 */
export const parseFakeArgs = (argv: string[], env: Record<string, string | undefined> = {}): FakeCliOptions => {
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
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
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

export type MigrateCliOptions = {
  config?: string
  dryRun: boolean
  from: string
  provider: string
  to?: string
}

/** Options for `payload-video-streaming migrate-cf-stream`. */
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

export const CLI_USAGE = `Usage: payload-video-streaming <command> [options]

Commands:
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
