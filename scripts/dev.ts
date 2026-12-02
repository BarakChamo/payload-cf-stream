/**
 * `npm run dev` – starts the Next.js dev app, plus the fake Cloudflare Stream server when no real
 * credentials are configured (or CF_STREAM_FAKE=1). No containers, no Cloudflare account needed.
 *
 * Under portless (`npm run dev`), the app is served at http(s)://payload-cf-stream.localhost and the
 * fake gets its own route, fake.payload-cf-stream.localhost. Without it (`npm run dev:direct` or the
 * E2E suite), the app uses --port/PORT and the fake a free local port.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const envFile = path.join(root, '.env')
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m?.[1] && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2]!.replace(/^['"]|['"]$/g, '')
    }
  }
}

const useFake =
  process.env.CF_STREAM_FAKE === '1' || !process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_STREAM_API_TOKEN
const port = process.argv.includes('--port') ? process.argv[process.argv.indexOf('--port') + 1]! : (process.env.PORT ?? '3000')
const env: NodeJS.ProcessEnv = { ...process.env, CF_STREAM_FAKE: useFake ? '1' : '0' }
const bin = (name: string) => path.join(root, 'node_modules', '.bin', name)

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port: free } = server.address() as { port: number }
      server.close(() => resolve(free))
    })
  })

const cleanups: (() => void)[] = []
const children: ChildProcess[] = []
if (useFake) {
  env.CF_STREAM_FAKE_PORT ||= String(await freePort())
  const portlessUrl = process.env.PORTLESS_URL
  if (portlessUrl && !env.CF_STREAM_FAKE_PUBLIC_URL) {
    // e.g. http://payload-cf-stream.localhost → route fake.payload-cf-stream → the fake's port
    const app = new URL(portlessUrl)
    const name = `fake.${app.hostname.split('.').slice(0, -1).join('.')}`
    try {
      execFileSync('portless', ['alias', name, env.CF_STREAM_FAKE_PORT, '--force'], { stdio: 'ignore' })
      env.CF_STREAM_FAKE_PUBLIC_URL = `${app.protocol}//fake.${app.host}`
      cleanups.push(() => {
        try {
          execFileSync('portless', ['alias', '--remove', name], { stdio: 'ignore' })
        } catch {
          // proxy already gone
        }
      })
    } catch {
      console.warn('[dev] could not register the fake with portless; using its local port instead')
    }
  }
  console.log('[dev] No Cloudflare credentials (or CF_STREAM_FAKE=1) – starting the fake Stream server')
  // Serve real HLS media so custom players (examples/players) can play in the dev app.
  env.CF_STREAM_FAKE_HLS_DIR ||= path.join(root, 'test/fixtures/hls')
  children.push(spawn(bin('tsx'), [path.join(root, 'src/bin/fake-stream.ts')], { env, stdio: 'inherit' }))
} else {
  console.log('[dev] Using the real Cloudflare Stream account from .env')
}
children.push(spawn(bin('next'), ['dev', 'dev', '--port', port], { cwd: root, env, stdio: 'inherit' }))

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
