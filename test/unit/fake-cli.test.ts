import { spawn } from 'node:child_process'
import path from 'node:path'

import { expect, it, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')

test('payload-video-streaming-fake starts the Cloudflare fake, serves its API and shuts down on SIGTERM', async () => {
	const child = spawn(
		process.execPath,
		[
			'--import',
			'tsx',
			path.join(root, 'src/bin/fake.ts'),
			'--provider',
			'cloudflare',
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
		const apiBaseUrl = await new Promise<string>((resolve, reject) => {
			let out = ''
			const timer = setTimeout(() => {
				reject(new Error(`fake did not start:\n${out}`))
			}, 20_000)
			child.stdout.on('data', (chunk: Buffer) => {
				out += chunk.toString()
				const match = /apiBaseUrl:\s+(\S+)/.exec(out)
				if (match) {
					clearTimeout(timer)
					resolve(match[1]!)
				}
			})
			child.on('exit', (code) => {
				reject(new Error(`fake exited early (${code}):\n${out}`))
			})
		})
		const res = await fetch(`${apiBaseUrl}/accounts/fake-account/stream`, {
			headers: { authorization: 'Bearer fake-token' },
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as { success: boolean }).success).toBe(true)
	} finally {
		const exit = new Promise<null | number>((r) => child.on('exit', r))
		child.kill('SIGTERM')
		await expect(exit).resolves.toBe(0)
	}
}, 30_000)

test('payload-video-streaming-fake --provider mux starts the Mux fake', async () => {
	const child = spawn(
		process.execPath,
		[
			'--import',
			'tsx',
			path.join(root, 'src/bin/fake.ts'),
			'--provider',
			'mux',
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
		const output = await new Promise<string>((resolve, reject) => {
			let out = ''
			const timer = setTimeout(() => {
				reject(new Error(`fake did not start:\n${out}`))
			}, 20_000)
			child.stdout.on('data', (chunk: Buffer) => {
				out += chunk.toString()
				if (out.includes('tokenSecret:')) {
					clearTimeout(timer)
					resolve(out)
				}
			})
			child.on('exit', (code) => {
				reject(new Error(`fake exited early (${code}):\n${out}`))
			})
		})
		const apiBaseUrl = /apiBaseUrl:\s+(\S+)/.exec(output)![1]!
		expect(JSON.parse(/delivery:\s+(\{.*\})/.exec(output)![1]!)).toEqual({
			image: `${apiBaseUrl}/image`,
			player: `${apiBaseUrl}/player`,
			stream: `${apiBaseUrl}/stream`,
		})
		const res = await fetch(`${apiBaseUrl}/video/v1/assets`, {
			headers: {
				authorization: `Basic ${Buffer.from('fake-token-id:fake-token-secret').toString('base64')}`,
			},
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as { data: unknown[] }).data).toEqual([])
	} finally {
		const exit = new Promise<null | number>((r) => child.on('exit', r))
		child.kill('SIGTERM')
		await expect(exit).resolves.toBe(0)
	}
}, 30_000)
