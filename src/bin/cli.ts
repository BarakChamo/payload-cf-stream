#!/usr/bin/env node
/**
 * `npx payload-video-streaming <command>`: see CLI_USAGE in ./args.ts.
 */
import { CLI_USAGE } from './args.js'

const [command, ...rest] = process.argv.slice(2)

if (command === 'migrate-cf-stream') {
  const { runMigrateCfStream } = await import('./migrate.js')
  process.exitCode = await runMigrateCfStream(rest)
} else if (command === 'fake') {
  const { runFake } = await import('./runFake.js')
  await runFake(rest)
} else {
  console.log(CLI_USAGE)
  process.exitCode = command && command !== 'help' && command !== '--help' ? 1 : 0
}
