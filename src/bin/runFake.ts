import { FAKE_PROVIDERS } from '../testing/index.js'
import { parseFakeArgs } from './args.js'

/**
 * @description Starts a fake provider from CLI arguments and prints how to configure the plugin for
 * it.
 */
export const runFake = async (argv: string[]): Promise<void> => {
	const options = parseFakeArgs(argv, process.env)
	const entry = FAKE_PROVIDERS[options.provider]
	const fake = await entry
		.create({
			hlsFixtureDir: options.hlsFixtureDir,
			port: options.port,
			processingDelayMs: options.delayMs,
			publicUrl: options.publicUrl,
		})
		.start()
	console.log(
		`[payload-video-streaming] fake ${options.provider} provider listening on ${fake.url}`,
	)
	console.log(`  provider options (pass to the provider factory):`)
	for (const [key, value] of Object.entries(fake.providerOptions)) {
		console.log(
			`  ${key}: ${typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)}`,
		)
	}
	const shutdown = () => {
		void fake.stop().finally(() => process.exit(0))
	}
	process.on('SIGINT', shutdown)
	process.on('SIGTERM', shutdown)
}
