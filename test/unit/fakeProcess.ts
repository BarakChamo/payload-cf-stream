/**
 * @description Runs the `payload-video-streaming-fake` CLI (src/bin/fake.ts) as a child process for
 * the CLI tests, waiting for its startup banner and stopping it again.
 */
import type { ChildProcessByStdio } from 'node:child_process'
import { spawn } from 'node:child_process'
import path from 'node:path'
import type { Readable } from 'node:stream'

const root = path.resolve(import.meta.dirname, '../..')

/** @description The fake's process: stdin ignored, stdout and stderr piped. */
export type FakeProcess = ChildProcessByStdio<null, Readable, Readable>

/** @description A started fake: the process, and its stdout up to the point it was ready. */
export interface StartedFake {
	child: FakeProcess
	output: string
}

/**
 * @description Spawns the fake for `provider` and resolves once `ready(stdout)` holds; rejects
 * after 20 seconds or when the process exits first. The child is returned with the output so the
 * caller can stop it with {@link stopFake}.
 */
export const startFake = async (
	provider: string,
	ready: (output: string) => boolean,
): Promise<StartedFake> => {
	const child = spawn(
		process.execPath,
		[
			'--import',
			'tsx',
			path.join(root, 'src/bin/fake.ts'),
			'--provider',
			provider,
			'--port',
			'0',
			'--delay',
			'10',
		],
		{ cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
	)
	return new Promise<StartedFake>((resolve, reject) => {
		let out = ''
		const timer = setTimeout(() => {
			child.kill('SIGTERM')
			reject(new Error(`fake did not start:\n${out}`))
		}, 20_000)
		child.stdout.on('data', (chunk: Buffer) => {
			out += chunk.toString()
			if (ready(out)) {
				clearTimeout(timer)
				resolve({ child, output: out })
			}
		})
		child.on('exit', (code) => {
			clearTimeout(timer)
			reject(new Error(`fake exited early (${String(code)}):\n${out}`))
		})
	})
}

/** @description Sends SIGTERM and resolves with the exit code. */
export const stopFake = async (child: FakeProcess): Promise<null | number> => {
	const exit = new Promise<null | number>((resolve) => {
		child.on('exit', (code) => {
			resolve(code)
		})
	})
	child.kill('SIGTERM')
	return exit
}

/**
 * @description The `key: value` lines of the fake's banner as an object; a key the banner lacks
 * throws, so a test reading it fails with a clear message.
 */
export const bannerValue = (output: string, key: string): string => {
	const match = new RegExp(String.raw`^\s+${key}:\s+(?<value>\S.*)$`, 'mu').exec(output)
	const value = match?.groups?.value
	if (value === undefined) {
		throw new Error(`the fake's banner has no ${key}:\n${output}`)
	}
	return value
}
