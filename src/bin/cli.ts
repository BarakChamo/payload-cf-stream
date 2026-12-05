#!/usr/bin/env node
/**
 * `npx payload-video-streaming <command>`: see CLI_USAGE in ./args.ts.
 */
import { CLI_USAGE } from './args.js'

const [command, ...rest] = process.argv.slice(2)

if (command === 'webhooks') {
  // Read the app's .env like Payload's own CLI does (variables already set win).
  const { existsSync } = await import('node:fs')
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile('.env')
  }
  const { runWebhooks } = await import('./webhooks.js')
  process.exitCode = await runWebhooks(rest)
} else if (command === 'orphans') {
  const { runOrphans } = await import('./orphans.js')
  process.exitCode = await runOrphans(rest)
  // Payload can leave timers running (e.g. jobs autoRun crons); this is a one-off command.
  process.exit()
} else if (command === 'migrate-cf-stream') {
  const { runMigrateCfStream } = await import('./migrate.js')
  process.exitCode = await runMigrateCfStream(rest)
} else if (command === 'fake') {
  const { runFake } = await import('./runFake.js')
  await runFake(rest)
} else {
  console.log(CLI_USAGE)
  process.exitCode = command && command !== 'help' && command !== '--help' ? 1 : 0
}
