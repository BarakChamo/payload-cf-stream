#!/usr/bin/env node
/** @description `npx payload-video-streaming <command>`: see CLI_USAGE in ./args.ts. */
import { CLI_USAGE } from './args.js'

/** @description Whether a file exists (any access error counts as missing, like `existsSync`). */
const fileExists = async (file: string): Promise<boolean> => {
	const { access } = await import('node:fs/promises')
	return access(file).then(
		() => true,
		() => false,
	)
}

const main = async (): Promise<void> => {
	const [command, ...rest] = process.argv.slice(2)
	if (command === 'webhooks') {
		// Read the app's .env like Payload's own CLI does (variables already set win).
		if ((await fileExists('.env')) && typeof process.loadEnvFile === 'function') {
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
		process.exitCode =
			command !== undefined && command !== '' && command !== 'help' && command !== '--help' ? 1 : 0
	}
}

// A rejection stays unhandled, so it is printed and exits non-zero as a top-level await would.
void main()
