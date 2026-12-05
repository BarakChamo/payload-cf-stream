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
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const input = path.join(root, 'test/fixtures/sample-2s.mp4')
const outDir = path.join(root, 'test/fixtures/hls')
const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string

rmSync(outDir, { force: true, recursive: true })
mkdirSync(outDir, { recursive: true })

execFileSync(
	ffmpeg,
	[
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
	],
	{ stdio: 'inherit' },
)

// ffmpeg omits CODECS from the master playlist; players use it to pick a decoder up front.
const master = path.join(outDir, 'video.m3u8')
writeFileSync(
	master,
	readFileSync(master, 'utf8').replace(/(#EXT-X-STREAM-INF:[^\n]*)/, '$1,CODECS="vp09.00.10.08"'),
)

console.log(
	`HLS fixture written to ${path.relative(root, outDir)}: ${readdirSync(outDir).sort().join(', ')}`,
)
