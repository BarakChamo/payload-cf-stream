/**
 * @description Builds the tiny HLS fixture the fake Stream server can serve (`FakeStream({
 * hlsFixtureDir })`), so real players (hls.js, Video.js, native Safari…) can load playable media in
 * tests and local dev.
 *
 * Npx tsx scripts/generate-hls-fixture.ts.
 *
 * Output: test/fixtures/hls/ – a master playlist `video.m3u8`, a media playlist, an init segment
 * and fMP4 segments, encoded as VP9 so Playwright's bundled Chromium (no proprietary codecs) can
 * decode it.
 */
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const input = path.join(root, 'test/fixtures/sample-2s.mp4')
const outDir = path.join(root, 'test/fixtures/hls')

/** @description Runs a command with inherited stdio; rejects when it fails. */
const run = async (file: string, args: string[]) =>
	new Promise<void>((resolve, reject) => {
		const child = spawn(file, args, { stdio: 'inherit' })
		child.once('error', reject)
		child.once('exit', (code, signal) => {
			if (code === 0) {
				resolve()
			} else {
				reject(new Error(`${file} exited with ${signal ?? String(code)}`))
			}
		})
	})

const main = async () => {
	const ffmpeg: unknown = createRequire(import.meta.url)('ffmpeg-static')
	if (typeof ffmpeg !== 'string') {
		throw new TypeError('ffmpeg-static has no binary for this platform')
	}
	await rm(outDir, { force: true, recursive: true })
	await mkdir(outDir, { recursive: true })

	await run(ffmpeg, [
		'-hide_banner',
		'-loglevel',
		'error',
		'-i',
		input,
		'-an',
		'-c:v',
		'libvpx-vp9',
		'-b:v',
		'150k',
		'-deadline',
		'realtime',
		'-cpu-used',
		'8',
		'-g',
		'15',
		'-f',
		'hls',
		'-hls_time',
		'1',
		'-hls_playlist_type',
		'vod',
		'-hls_segment_type',
		'fmp4',
		'-hls_fmp4_init_filename',
		'init.mp4',
		'-hls_segment_filename',
		path.join(outDir, 'seg%d.m4s'),
		'-master_pl_name',
		'video.m3u8',
		path.join(outDir, 'stream.m3u8'),
	])

	// Ffmpeg omits CODECS from the master playlist; players use it to pick a decoder up front.
	const master = path.join(outDir, 'video.m3u8')
	const playlist = await readFile(master, 'utf8')
	await writeFile(
		master,
		playlist.replace(/(?<inf>#EXT-X-STREAM-INF:[^\n]*)/u, '$<inf>,CODECS="vp09.00.10.08"'),
	)

	const written = await readdir(outDir)
	console.log(
		`HLS fixture written to ${path.relative(root, outDir)}: ${written.toSorted().join(', ')}`,
	)
}

main().catch((error: unknown) => {
	console.error(error)
	process.exit(1)
})
