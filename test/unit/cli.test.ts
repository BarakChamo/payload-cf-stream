import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { CLI_USAGE, parseFakeArgs, parseMigrateArgs } from '../../src/bin/args.js'

const root = path.resolve(import.meta.dirname, '../..')

describe('fake CLI arguments', () => {
  it('reads flags, then environment variables, then defaults', () => {
    expect(parseFakeArgs([], {})).toEqual({ delayMs: 1500, hlsFixtureDir: undefined, port: 4870, provider: 'cloudflare', publicUrl: undefined })
    expect(
      parseFakeArgs([], { VIDEO_FAKE_DELAY_MS: '10', VIDEO_FAKE_HLS_DIR: '/hls', VIDEO_FAKE_PORT: '5000', VIDEO_FAKE_PUBLIC_URL: 'http://f', VIDEO_PROVIDER: 'cloudflare' }),
    ).toEqual({ delayMs: 10, hlsFixtureDir: '/hls', port: 5000, provider: 'cloudflare', publicUrl: 'http://f' })
    expect(
      parseFakeArgs(['--provider', 'cloudflare', '--port', '0', '--delay', '5', '--hls-fixture', 'x', '--public-url', 'http://p'], { VIDEO_FAKE_PORT: '5000' }),
    ).toEqual({ delayMs: 5, hlsFixtureDir: 'x', port: 0, provider: 'cloudflare', publicUrl: 'http://p' })
    expect(parseFakeArgs([], { PORT: '6000' }).port).toBe(6000)
  })

  it('rejects unknown providers, bad ports and unknown flags', () => {
    expect(() => parseFakeArgs(['--provider', 'vimeo'])).toThrow(/Unknown provider "vimeo". Available: cloudflare/)
    expect(() => parseFakeArgs(['--port', 'abc'])).toThrow(/Invalid port/)
    expect(() => parseFakeArgs(['--nope'])).toThrow()
  })
})

describe('migrate-cf-stream arguments', () => {
  it('has sensible defaults and reads every option', () => {
    expect(parseMigrateArgs([])).toEqual({ config: undefined, dryRun: false, from: 'cf-stream-videos', provider: 'cloudflare', to: undefined })
    expect(parseMigrateArgs(['--from', 'old', '--to', 'old', '--dry-run', '--config', 'src/payload.config.ts', '--provider', 'cf'])).toEqual({
      config: 'src/payload.config.ts',
      dryRun: true,
      from: 'old',
      provider: 'cf',
      to: 'old',
    })
  })
})

describe('payload-video-streaming CLI', () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', path.join(root, 'src/bin/cli.ts'), ...args], { cwd: root, encoding: 'utf8' })

  it('prints usage, and fails on unknown commands', () => {
    const help = run('help')
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('migrate-cf-stream')
    expect(CLI_USAGE).toContain('--dry-run')
    expect(run('nope').status).toBe(1)
  }, 30_000)
})
