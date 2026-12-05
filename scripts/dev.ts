/**
 * @description `npm run dev` – starts the Next.js dev app, plus the fake video provider when no
 * real credentials are configured (or VIDEO_FAKE=1). No containers, no provider account needed.
 *
 * VIDEO_PROVIDER picks the fake (default `cloudflare`).
 *
 * Under portless (`npm run dev`), the app is served at http(s)://payload-video-streaming.localhost
 * and the fake gets its own route, fake.payload-video-streaming.localhost. Without it (`npm run
 * dev:direct` or the E2E suite), the app uses --port/PORT and the fake a free local port.
 */
import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import path from 'node:path'

import { isSet, loadDevEnv } from '../dev/helpers/env.js'

/** @description Runs a command to completion, ignoring its output. */
const execFileAsync = async (file: string, args: string[]) =>
	new Promise<void>((resolve, reject) => {
		execFile(file, args, (error) => {
			if (error) {
				reject(new Error(`${file} ${args.join(' ')} failed`, { cause: error }))
			} else {
				resolve()
			}
		})
	})
const root = path.resolve(import.meta.dirname, '..')

const allSet = (...names: string[]): boolean =>
	names.every((name): boolean => isSet(process.env[name]))

const bin = (name: string) => path.join(root, 'node_modules', '.bin', name)

const freePort = async () =>
	new Promise<number>((resolve, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (address === null || typeof address === 'string') {
				reject(new Error('Could not read the free port'))
				return
			}
			server.close(() => {
				resolve(address.port)
			})
		})
	})

/** @description The --port argument, else PORT, else 3000. */
const appPort = (): string => {
	const index = process.argv.indexOf('--port')
	if (index === -1) {
		return process.env.PORT ?? '3000'
	}
	const value = process.argv[index + 1]
	if (value === undefined) {
		console.error('[dev] --port needs a value')
		process.exit(1)
	}
	return value
}

/**
 * @description Under portless, routes fake.<app host> to the fake's port and returns the cleanup
 * that removes that route again.
 */
const registerFakeWithPortless = async (
	env: NodeJS.ProcessEnv,
	portlessUrl: string,
	fakePort: string,
): Promise<(() => void) | undefined> => {
	// E.g. http://payload-video-streaming.localhost → route fake.payload-video-streaming → the fake's port
	const app = new URL(portlessUrl)
	const name = `fake.${app.hostname.split('.').slice(0, -1).join('.')}`
	try {
		await execFileAsync('portless', ['alias', name, fakePort, '--force'])
	} catch {
		console.warn('[dev] could not register the fake with portless; using its local port instead')
		return undefined
	}
	env.VIDEO_FAKE_PUBLIC_URL = `${app.protocol}//fake.${app.host}`
	return () => {
		execFileAsync('portless', ['alias', '--remove', name]).catch(() => {
			// Proxy already gone
		})
	}
}

const main = async () => {
	loadDevEnv()
	const provider = isSet(process.env.VIDEO_PROVIDER) ? process.env.VIDEO_PROVIDER : 'cloudflare'
	/** @description Whether .env has credentials for the selected provider. */
	const hasCredentials: Record<string, boolean> = {
		cloudflare: allSet('CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN'),
		bunny: allSet('BUNNY_STREAM_LIBRARY_ID', 'BUNNY_STREAM_API_KEY', 'BUNNY_STREAM_CDN_HOSTNAME'),
		mux: allSet('MUX_TOKEN_ID', 'MUX_TOKEN_SECRET'),
	}
	const useFake = process.env.VIDEO_FAKE === '1' || hasCredentials[provider] !== true
	const port = appPort()
	const env: NodeJS.ProcessEnv = {
		...process.env,
		VIDEO_FAKE: useFake ? '1' : '0',
		VIDEO_PROVIDER: provider,
	}

	const cleanups: (() => void)[] = []
	const children: ChildProcess[] = []
	if (useFake) {
		const fakePort = isSet(env.VIDEO_FAKE_PORT) ? env.VIDEO_FAKE_PORT : String(await freePort())
		env.VIDEO_FAKE_PORT = fakePort
		const portlessUrl = process.env.PORTLESS_URL
		if (isSet(portlessUrl) && !isSet(env.VIDEO_FAKE_PUBLIC_URL)) {
			const cleanup = await registerFakeWithPortless(env, portlessUrl, fakePort)
			if (cleanup) {
				cleanups.push(cleanup)
			}
		}
		console.log(
			`[dev] No ${provider} credentials (or VIDEO_FAKE=1) – starting the fake ${provider} provider`,
		)
		// Serve real HLS media so custom players (examples/players) can play in the dev app.
		if (!isSet(env.VIDEO_FAKE_HLS_DIR)) {
			env.VIDEO_FAKE_HLS_DIR = path.join(root, 'test/fixtures/hls')
		}
		children.push(
			spawn(bin('tsx'), [path.join(root, 'src/bin/fake.ts'), '--provider', provider], {
				env,
				stdio: 'inherit',
			}),
		)
	} else {
		console.log(`[dev] Using the real ${provider} account from .env`)
	}
	children.push(
		spawn(bin('next'), ['dev', 'dev', '--port', port], { cwd: root, env, stdio: 'inherit' }),
	)

	let stopped = false
	const stop = () => {
		if (stopped) {
			return
		}
		stopped = true
		for (const c of children) {
			c.kill('SIGTERM')
		}
		for (const cleanup of cleanups) {
			cleanup()
		}
	}
	process.on('SIGINT', stop)
	process.on('SIGTERM', stop)
	for (const c of children) {
		c.on('exit', (code) => {
			stop()
			process.exitCode = code ?? 0
		})
	}
}

main().catch((error: unknown) => {
	console.error(error)
	process.exit(1)
})
