import { spawn } from 'node:child_process'
import path from 'node:path'

import { expect, it, test } from 'vitest'

import { parseFakeArgs } from '../../../src/bin/args.js'

const root = path.resolve(import.meta.dirname, '../../..')

test('parses --provider bunny', () => {
	expect(parseFakeArgs(['--provider', 'bunny']).provider).toBe('bunny')
	expect(parseFakeArgs([], { VIDEO_PROVIDER: 'bunny' }).provider).toBe('bunny')
})

test('payload-video-streaming-fake --provider bunny serves the Stream API and shuts down on SIGTERM', async () => {
	const child = spawn(
		process.execPath,
		[
			'--import',
			'tsx',
			path.join(root, 'src/bin/fake.ts'),
			'--provider',
			'bunny',
			'--port',
			'0',
			'--delay',
			'10',
		],
		{
			cwd: root,
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	)
	try {
		const options = await new Promise<Record<string, string>>((resolve, reject) => {
			let out = ''
			const timer = setTimeout(() => {
				reject(new Error(`fake did not start:\n${out}`))
			}, 20_000)
			child.stdout.on('data', (chunk: Buffer) => {
				out += chunk.toString()
				if (/libraryId:\s+\S+/.test(out) && /apiKey:\s+\S+/.test(out)) {
					clearTimeout(timer)
					resolve(
						Object.fromEntries([...out.matchAll(/^\s+(\w+): (\S+)$/gm)].map((m) => [m[1]!, m[2]!])),
					)
				}
			})
			child.on('exit', (code) => {
				reject(new Error(`fake exited early (${code}):\n${out}`))
			})
		})
		expect(options.cdnHostname).toBe(`${options.apiBaseUrl}/cdn`)
		const res = await fetch(`${options.apiBaseUrl}/library/${options.libraryId}/videos`, {
			headers: { AccessKey: options.apiKey! },
		})
		expect(res.status).toBe(200)
		await expect(res.json()).resolves.toMatchObject({ items: [], totalItems: 0 })
	} finally {
		const exit = new Promise<null | number>((r) => child.on('exit', r))
		child.kill('SIGTERM')
		await expect(exit).resolves.toBe(0)
	}
}, 30_000)
