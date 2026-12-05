import { spawn } from 'node:child_process'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { CLI_USAGE, parseFakeArgs, parseMigrateArgs, parseOrphansArgs } from '../../src/bin/args.js'
import { formatOrphans } from '../../src/bin/orphans.js'

describe('orphans arguments', () => {
	it('is a dry run with the plugin defaults unless told otherwise', () => {
		expect(parseOrphansArgs([])).toStrictEqual({
			config: undefined,
			creator: undefined,
			delete: false,
			json: false,
			olderThanDays: undefined,
			provider: undefined,
		})
		expect(
			parseOrphansArgs([
				'--delete',
				'--older-than',
				'0',
				'--creator',
				'site',
				'--provider',
				'mux',
				'--json',
				'--config',
				'c.ts',
			]),
		).toStrictEqual({
			config: 'c.ts',
			creator: 'site',
			delete: true,
			json: true,
			olderThanDays: 0,
			provider: 'mux',
		})
		expect(parseOrphansArgs(['--all-creators']).creator).toBeNull()
	})

	it('rejects bad values', () => {
		expect(() => parseOrphansArgs(['--older-than', '-1'])).toThrow(/--older-than/u)
		expect(() => parseOrphansArgs(['--older-than', ''])).toThrow(/--older-than/u)
		expect(() => parseOrphansArgs(['--creator', 'a', '--all-creators'])).toThrow(/either/u)
		expect(() => parseOrphansArgs(['--creator', ' '])).toThrow(/--creator/u)
		expect(() => parseOrphansArgs(['--yes'])).toThrow("Unknown option '--yes'")
	})
})

describe('orphans output', () => {
	const base = {
		creator: 'site',
		deleted: 0,
		dryRun: true,
		failed: 0,
		olderThanDays: 7,
		orphans: [],
		providers: ['cloudflare'],
		recent: 0,
		scanned: 3,
	}
	const orphan = {
		assetId: 'abc',
		createdAt: '2025-01-01T00:00:00.000Z',
		creator: 'site',
		deleted: false,
		duration: 75,
		provider: 'cloudflare',
		reason: 'unreferenced' as const,
		size: 1536,
		status: 'ready',
		title: 'Intro',
	}

	it('lists what would be deleted, with details', () => {
		const lines = formatOrphans({ ...base, orphans: [orphan], recent: 2 })
		expect(lines[0]).toBe('Checked 3 video(s) on cloudflare (creator "site", older than 7 day(s)).')
		expect(lines).toContain('Skipped 2 unreferenced video(s) newer than 7 day(s).')
		expect(lines).toContain(
			'  cloudflare  abc  "Intro"  created 2025-01-01, 1.5 KB, 1:15, creator site',
		)
		expect(lines.at(-1)).toMatch(/^Dry run/u)
	})

	it('reports deletes, failures and a missing creator filter', () => {
		const lines = formatOrphans({
			...base,
			creator: null,
			deleted: 1,
			dryRun: false,
			failed: 1,
			orphans: [
				{ ...orphan, deleted: true },
				{
					...orphan,
					assetId: 'def',
					creator: null,
					deleteError: 'HTTP 500',
					duration: null,
					reason: 'failedDelete',
					size: null,
				},
			],
		})
		expect(lines).toContain(
			'  cloudflare  abc  "Intro"  created 2025-01-01, 1.5 KB, 1:15, creator site deleted',
		)
		expect(lines).toContain(
			'  cloudflare  def  "Intro"  created 2025-01-01, delete failed earlier NOT deleted: HTTP 500',
		)
		expect(lines).toContain('Deleted 1, failed 1.')
		expect(lines.at(-1)).toMatch(/No creator filter/u)
		expect(formatOrphans(base)).toContain('No orphaned videos.')
	})
})

const root = path.resolve(import.meta.dirname, '../..')

/**
 * @description Runs the `payload-video-streaming` CLI with `args`, collecting its exit code and
 * stdout.
 */
const runCli = async (...args: string[]): Promise<{ status: null | number; stdout: string }> =>
	new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			['--import', 'tsx', path.join(root, 'src/bin/cli.ts'), ...args],
			{ cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
		)
		let stdout = ''
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (chunk: string) => {
			stdout += chunk
		})
		child.stderr.resume()
		child.on('error', reject)
		child.on('close', (status) => {
			resolve({ status, stdout })
		})
	})

describe('fake CLI arguments', () => {
	it('reads flags, then environment variables, then defaults', () => {
		expect(parseFakeArgs([], {})).toStrictEqual({
			delayMs: 1500,
			hlsFixtureDir: undefined,
			port: 4870,
			provider: 'cloudflare',
			publicUrl: undefined,
		})
		expect(
			parseFakeArgs([], {
				VIDEO_FAKE_DELAY_MS: '10',
				VIDEO_FAKE_HLS_DIR: '/hls',
				VIDEO_FAKE_PORT: '5000',
				VIDEO_FAKE_PUBLIC_URL: 'http://f',
				VIDEO_PROVIDER: 'cloudflare',
			}),
		).toStrictEqual({
			delayMs: 10,
			hlsFixtureDir: '/hls',
			port: 5000,
			provider: 'cloudflare',
			publicUrl: 'http://f',
		})
		expect(
			parseFakeArgs(
				[
					'--provider',
					'cloudflare',
					'--port',
					'0',
					'--delay',
					'5',
					'--hls-fixture',
					'x',
					'--public-url',
					'http://p',
				],
				{ VIDEO_FAKE_PORT: '5000' },
			),
		).toStrictEqual({
			delayMs: 5,
			hlsFixtureDir: 'x',
			port: 0,
			provider: 'cloudflare',
			publicUrl: 'http://p',
		})
		expect(parseFakeArgs([], { PORT: '6000' }).port).toBe(6000)
	})

	it('rejects unknown providers, bad ports and unknown flags', () => {
		expect(() => parseFakeArgs(['--provider', 'vimeo'])).toThrow(
			/Unknown provider "vimeo". Available: cloudflare/u,
		)
		expect(() => parseFakeArgs(['--port', 'abc'])).toThrow(/Invalid port/u)
		expect(() => parseFakeArgs(['--nope'])).toThrow("Unknown option '--nope'")
	})
})

describe('migrate-cf-stream arguments', () => {
	it('has sensible defaults and reads every option', () => {
		expect(parseMigrateArgs([])).toStrictEqual({
			config: undefined,
			dryRun: false,
			from: 'cf-stream-videos',
			provider: 'cloudflare',
			to: undefined,
		})
		expect(
			parseMigrateArgs([
				'--from',
				'old',
				'--to',
				'old',
				'--dry-run',
				'--config',
				'src/payload.config.ts',
				'--provider',
				'cf',
			]),
		).toStrictEqual({
			config: 'src/payload.config.ts',
			dryRun: true,
			from: 'old',
			provider: 'cf',
			to: 'old',
		})
	})
})

describe('payload-video-streaming CLI', () => {
	it('prints usage, and fails on unknown commands', async () => {
		const help = await runCli('help')
		expect(help.status).toBe(0)
		expect(help.stdout).toContain('migrate-cf-stream')
		expect(CLI_USAGE).toContain('--dry-run')
		const unknown = await runCli('nope')
		expect(unknown.status).toBe(1)
	}, 30_000)
})
