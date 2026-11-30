/**
 * `npm run dev` – starts the Next.js dev app, plus the fake Cloudflare Stream server when no real
 * credentials are configured (or CF_STREAM_FAKE=1). No containers, no Cloudflare account needed.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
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
const env = { ...process.env, CF_STREAM_FAKE: useFake ? '1' : '0' }
const bin = (name: string) => path.join(root, 'node_modules', '.bin', name)

const children: ChildProcess[] = []
if (useFake) {
  console.log('[dev] No Cloudflare credentials (or CF_STREAM_FAKE=1) – starting the fake Stream server')
  children.push(spawn(bin('tsx'), [path.join(root, 'src/bin/fake-stream.ts')], { env, stdio: 'inherit' }))
} else {
  console.log('[dev] Using the real Cloudflare Stream account from .env')
}
children.push(spawn(bin('next'), ['dev', 'dev', '--port', port], { cwd: root, env, stdio: 'inherit' }))

const stop = () => {
  for (const c of children) {
    c.kill('SIGTERM')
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
