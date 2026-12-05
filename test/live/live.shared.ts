import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * @description Shared by the live tests: optional settings from the environment, the fixtures, and
 * small polling helpers.
 */
import { typed } from '../helpers/typed.js'

/** @description Reads an optional variable; an empty value counts as unset. */
export const envOr = (name: string, fallback: string): string => {
	const value = process.env[name]
	return value === undefined || value === '' ? fallback : value
}

/** @description True when every named variable is set to a non-empty value. */
export const hasEnv = (...names: string[]): boolean =>
	names.every((name) => (process.env[name] ?? '') !== '')

/** @description True for a non-empty string (an optional setting that is present). */
export const isSet = (value: null | string | undefined): value is string =>
	value !== undefined && value !== null && value !== ''

export const CREATOR = 'payload-video-streaming-test'

/** @description A public 10s sample video (origin supports HEAD + range requests). */
export const PUBLIC_SAMPLE = envOr(
	'VIDEO_LIVE_IMPORT_URL',
	'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4',
)

/**
 * @description A public audio file (an MP3 on GitHub, which answers HEAD and range requests) for
 * the audio track tests.
 */
export const PUBLIC_AUDIO = envOr(
	'VIDEO_LIVE_AUDIO_URL',
	'https://raw.githubusercontent.com/mdn/webaudio-examples/main/audio-basics/outfoxing.mp3',
)

/** @description A public PNG the providers can download (override with VIDEO_LIVE_WATERMARK_URL). */
export const WATERMARK_URL = envOr(
	'VIDEO_LIVE_WATERMARK_URL',
	'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png',
)

const fixtures = path.resolve(import.meta.dirname, '../fixtures')

/** @description A fixture file's bytes. */
export type Fixture = Buffer<ArrayBuffer>

/** @description Reads a file from test/fixtures. */
export const readFixture = async (name: string): Promise<Fixture> =>
	readFile(path.join(fixtures, name))

/** @description Reads a text file from test/fixtures. */
export const readFixtureText = async (name: string): Promise<string> =>
	readFile(path.join(fixtures, name), 'utf8')

/** @description CDNs may serve the previous state for a while after a change: polls a URL's status. */
export const pollStatus = async (
	url: string,
	expected: number[],
	timeoutMs: number,
): Promise<number> => {
	const start = Date.now()
	let status = 0
	while (Date.now() - start < timeoutMs) {
		const res = await fetch(url, { cache: 'no-store' })
		status = res.status
		if (expected.includes(status)) {
			return status
		}
		await sleep(3000)
	}
	return status
}

/** @description The `TYPE=AUDIO` lines of an HLS manifest, fetched fresh. */
export const audioLines = async (hls: string): Promise<string[]> => {
	const res = await fetch(hls, { cache: 'no-store' })
	const manifest = await res.text()
	return manifest.split('\n').filter((l) => l.includes('TYPE=AUDIO'))
}

/** @description Parses a response body as `T`. */
export const json = async <T>(res: Response): Promise<T> => {
	const body: unknown = await res.json()
	return typed<T>(body)
}
