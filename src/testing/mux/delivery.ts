/**
 * @description Delivery: `stream.mux.com`, `image.mux.com` and `player.mux.com`, with signed
 * tokens checked per audience.
 */
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import nodePath from 'node:path'

import { MUX_AUDIENCES } from '../../providers/mux/signing.js'
import type { MuxAudience } from '../../providers/mux/signing.js'
import type { MuxAsset, MuxPlaybackId } from '../../providers/mux/types.js'
import {
	fakePlayerPage,
	fixtureContentType,
	placeholderSvg,
	STUB_PLAYLIST,
} from '../shared/http.js'
import { decodeJwt, numberClaim, stringClaim, verifyRs256 } from '../shared/jwt.js'
import { CORS } from './http.js'
import type { MuxHandler } from './http.js'
import type { MuxState } from './state.js'

const findByPlaybackId = (
	state: MuxState,
	playbackId: string,
): { asset: MuxAsset; playback: MuxPlaybackId } | null => {
	for (const asset of state.assets.values()) {
		const playback = asset.playback_ids?.find((p) => p.id === playbackId)
		if (playback) {
			return { asset, playback }
		}
	}
	return null
}

/** @description True when `token` is a valid signed-playback token for `playbackId` and `audience`. */
const validToken = (
	state: MuxState,
	token: string,
	playbackId: string,
	audience: MuxAudience,
): boolean => {
	const jwt = decodeJwt(token)
	if (typeof jwt === 'string') {
		return false
	}
	const kid = stringClaim(jwt.header, 'kid') ?? stringClaim(jwt.payload, 'kid')
	const key = kid === undefined || kid === '' ? undefined : state.keys.get(kid)
	if (!verifyRs256(jwt, key)) {
		return false
	}
	const exp = numberClaim(jwt.payload, 'exp')
	return (
		exp !== undefined &&
		exp !== 0 &&
		exp >= Date.now() / 1000 &&
		stringClaim(jwt.payload, 'sub') === playbackId &&
		stringClaim(jwt.payload, 'aud') === MUX_AUDIENCES[audience]
	)
}

/**
 * @description Verifies a delivery request: public ids need nothing, signed ids a valid token for
 * `audience`. Returns the asset, or an HTTP status.
 */
const authorizeDelivery = (
	state: MuxState,
	playbackId: string,
	audience: MuxAudience,
	token: null | string,
): MuxAsset | number => {
	const found = findByPlaybackId(state, playbackId)
	if (!found) {
		return 404
	}
	if (found.playback.policy === 'public') {
		return found.asset
	}
	if (token === null || token === '') {
		return 403
	}
	return validToken(state, token, playbackId, audience) ? found.asset : 403
}

const tokenQuery = (token: null | string): string =>
	token === null || token === '' ? '' : `?token=${encodeURIComponent(token)}`

/** @description Points every URI in a playlist at `${prefix}…` and carries the token along. */
const rewritePlaylist = (text: string, prefix: string, token: null | string): string => {
	const rewrite = (uri: string) =>
		/^[a-z]+:\/\//iu.test(uri) ? uri : `${prefix}${uri}${tokenQuery(token)}`
	const rewriteLine = (line: string) => {
		if (line.startsWith('#')) {
			return line.replaceAll(/URI="(?<uri>[^"]+)"/gu, (_m, uri: string) => `URI="${rewrite(uri)}"`)
		}
		const trimmed = line.trim()
		return trimmed === '' ? line : rewrite(trimmed)
	}
	return text
		.split('\n')
		.map((line) => rewriteLine(line))
		.join('\n')
}

/** @description Serves a file of the HLS fixture, if one is configured. False when not served. */
const serveFixture = async (
	state: MuxState,
	res: ServerResponse,
	file: string,
	transform: (text: string) => string,
): Promise<boolean> => {
	const dir = state.settings.hlsFixtureDir
	if (dir === undefined || dir === '' || !/^[\w-]+\.(?:m3u8|m4s|mp4)$/u.test(file)) {
		return false
	}
	try {
		const body = await readFile(nodePath.join(dir, file))
		res.writeHead(200, { ...CORS, 'content-type': fixtureContentType(file) })
		res.end(file.endsWith('.m3u8') ? transform(body.toString('utf8')) : body)
	} catch {
		res.writeHead(404, CORS)
		res.end('Not Found')
	}
	return true
}

const DENIALS: Record<number, string> = { 403: 'Forbidden', 412: 'Not ready' }

const deny = (res: ServerResponse, status: number): true => {
	res.writeHead(status, { ...CORS, 'content-type': 'text/plain' })
	res.end(DENIALS[status] ?? 'Not Found')
	return true
}

/** @description `stream.mux.com/:playbackId.m3u8`. */
const master: MuxHandler = async ({ res, state, url }) => {
	const match = /^\/stream\/(?<pid>[^/.]+)\.m3u8$/u.exec(url.pathname)
	if (match?.groups?.pid === undefined) {
		return false
	}
	const token = url.searchParams.get('token')
	const pid = decodeURIComponent(match.groups.pid)
	const auth = authorizeDelivery(state, pid, 'video', token)
	if (typeof auth === 'number') {
		return deny(res, auth)
	}
	if (auth.status !== 'ready') {
		return deny(res, 412)
	}
	const prefix = `${encodeURIComponent(pid)}/`
	if (await serveFixture(state, res, 'video.m3u8', (t) => rewritePlaylist(t, prefix, token))) {
		return true
	}
	res.writeHead(200, { ...CORS, 'content-type': 'application/vnd.apple.mpegurl' })
	res.end(STUB_PLAYLIST)
	return true
}

/** @description `stream.mux.com/:playbackId/:file`: static renditions and fixture files. */
const streamFile: MuxHandler = async ({ res, state, url }) => {
	const match = /^\/stream\/(?<pid>[^/]+)\/(?<file>.+)$/u.exec(url.pathname)
	if (match?.groups?.pid === undefined || match.groups.file === undefined) {
		return false
	}
	const token = url.searchParams.get('token')
	const auth = authorizeDelivery(state, decodeURIComponent(match.groups.pid), 'video', token)
	if (typeof auth === 'number') {
		return deny(res, auth)
	}
	const { file } = match.groups
	const rendition = auth.static_renditions?.files?.find((f) => f.name === file)
	if (rendition && (file.endsWith('.mp4') || file.endsWith('.m4a'))) {
		// `mp4_support` files have no status of their own: the aggregate one applies.
		const ready = (rendition.status ?? auth.static_renditions?.status) === 'ready'
		res.writeHead(ready ? 200 : 404, {
			...CORS,
			'content-type': file.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4',
		})
		res.end()
		return true
	}
	if (await serveFixture(state, res, file, (t) => rewritePlaylist(t, '', token))) {
		return true
	}
	return deny(res, 404)
}

const cueTime = (n: number): string => `00:00:${String(Math.floor(n)).padStart(2, '0')}.000`

/** @description Like Mux: one tile per second of video, from a single sprite next to the track. */
const storyboard = (sprite: string, duration: number | undefined): string => {
	const seconds = Math.max(1, Math.ceil(duration ?? 5))
	const cues = Array.from({ length: seconds }, (_, i) => {
		const tile = `${(i % 5) * 160},${Math.floor(i / 5) * 90},160,90`
		return `${cueTime(i)} --> ${cueTime(i + 1)}\n${sprite}#xywh=${tile}`
	})
	return `WEBVTT\n\n${cues.join('\n\n')}\n`
}

const IMAGE_AUDIENCES: Record<string, MuxAudience> = {
	animated: 'gif',
	storyboard: 'storyboard',
	thumbnail: 'thumbnail',
}

/** @description `image.mux.com/:playbackId/(thumbnail|animated|storyboard).:ext`. */
const image: MuxHandler = async ({ res, state, url }) => {
	const match =
		/^\/image\/(?<pid>[^/]+)\/(?<kind>thumbnail|animated|storyboard)\.(?<ext>\w+)$/u.exec(
			url.pathname,
		)
	const { ext, kind, pid } = match?.groups ?? {}
	if (pid === undefined || kind === undefined || ext === undefined) {
		return false
	}
	const token = url.searchParams.get('token')
	const audience = IMAGE_AUDIENCES[kind] ?? 'storyboard'
	const auth = authorizeDelivery(state, decodeURIComponent(pid), audience, token)
	if (typeof auth === 'number') {
		return deny(res, auth)
	}
	if (kind === 'storyboard' && ext !== 'jpg') {
		const sprite = `${url.origin}${url.pathname.replace(/storyboard\.\w+$/u, 'storyboard.jpg')}${tokenQuery(token)}`
		res.writeHead(200, { ...CORS, 'content-type': ext === 'vtt' ? 'text/vtt' : 'application/json' })
		res.end(ext === 'vtt' ? storyboard(sprite, auth.duration) : '{}')
		return true
	}
	res.writeHead(200, { ...CORS, 'content-type': 'image/svg+xml' })
	res.end(placeholderSvg('#433'))
	return true
}

/** @description `player.mux.com/[watch/]:playbackId`. */
const player: MuxHandler = async ({ res, state, url }) => {
	const match = /^\/player\/(?:watch\/)?(?<pid>[^/]+)$/u.exec(url.pathname)
	if (match?.groups?.pid === undefined) {
		return false
	}
	const pid = decodeURIComponent(match.groups.pid)
	const auth = authorizeDelivery(state, pid, 'video', url.searchParams.get('playback-token'))
	if (typeof auth === 'number') {
		return deny(res, auth)
	}
	const thumbToken = url.searchParams.get('thumbnail-token')
	const thumbAuth =
		thumbToken === null || thumbToken === ''
			? undefined
			: authorizeDelivery(state, pid, 'thumbnail', thumbToken)
	if (typeof thumbAuth === 'number') {
		return deny(res, 403)
	}
	res.writeHead(200, { 'content-type': 'text/html' })
	res.end(fakePlayerPage(`<div data-testid="fake-player">Fake Mux player: ${pid}</div>`))
	return true
}

/** @description Delivery routes (GET only), in the order they are tried. */
export const DELIVERY_ROUTES: readonly MuxHandler[] = [master, streamFile, image, player]
