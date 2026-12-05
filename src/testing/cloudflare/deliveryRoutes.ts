/**
 * @description Delivery (`/delivery/:id/…`): manifests, the player, thumbnails, downloads,
 * captions.
 */
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import nodePath from 'node:path'

import {
	fakePlayerPage,
	fixtureContentType,
	placeholderSvg,
	STUB_PLAYLIST,
} from '../shared/http.js'
import { numberClaim, stringClaim, decodeJwt, verifyRs256 } from '../shared/jwt.js'
import { CORS } from './http.js'
import type { CloudflareHandler } from './http.js'
import type { CloudflareState } from './state.js'
import type { FakeVideo } from './types.js'

/** @description A 1×1 GIF: enough for players and tests that load animated thumbnails. */
const GIF_1X1 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/**
 * @description Verifies a delivery id (uid or JWT) and returns the video, or an HTTP status on
 * failure.
 */
const resolveDelivery = (state: CloudflareState, id: string): FakeVideo | number => {
	const direct = state.videos.get(id)
	if (direct) {
		return direct.requireSignedURLs === true ? 401 : direct
	}
	const jwt = decodeJwt(id)
	if (jwt === 'malformed') {
		return 404
	}
	if (jwt === 'invalid') {
		return 401
	}
	const kid = stringClaim(jwt.header, 'kid')
	const key = kid === undefined || kid === '' ? undefined : state.keys.get(kid)
	if (!verifyRs256(jwt, key)) {
		return 401
	}
	const now = Date.now() / 1000
	const exp = numberClaim(jwt.payload, 'exp')
	const nbf = numberClaim(jwt.payload, 'nbf')
	if (
		exp === undefined ||
		exp === 0 ||
		exp < now ||
		(nbf !== undefined && nbf !== 0 && nbf > now)
	) {
		return 401
	}
	const sub = stringClaim(jwt.payload, 'sub')
	const video = sub === undefined || sub === '' ? undefined : state.videos.get(sub)
	return video ?? 404
}

const send = (res: ServerResponse, type: string, body: Buffer | string): void => {
	res.writeHead(200, { ...CORS, 'content-type': type })
	res.end(body)
}

const serveFixture = async (res: ServerResponse, dir: string, file: string): Promise<void> => {
	try {
		const body = await readFile(nodePath.join(dir, file))
		send(res, fixtureContentType(file), body)
	} catch {
		res.writeHead(404, CORS)
		res.end('Not Found')
	}
}

const STATIC_ASSETS: Record<string, { body: Buffer | string; type: string }> = {
	'manifest/video.m3u8': { body: STUB_PLAYLIST, type: 'application/vnd.apple.mpegurl' },
	'manifest/video.mpd': {
		body: '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"/>',
		type: 'application/dash+xml',
	},
	'thumbnails/thumbnail.gif': { body: Buffer.from(GIF_1X1, 'base64'), type: 'image/gif' },
}

/** @description Answers a delivery asset of a resolved video. */
const serveAsset = async (
	state: CloudflareState,
	res: ServerResponse,
	video: FakeVideo,
	asset: string,
): Promise<void> => {
	const fixtureFile = /^manifest\/(?<file>[\w-]+\.(?:m3u8|m4s|mp4))$/u.exec(asset)?.groups?.file
	const dir = state.settings.hlsFixtureDir
	if (fixtureFile !== undefined && dir !== undefined && dir !== '') {
		await serveFixture(res, dir, fixtureFile)
		return
	}
	const fixed = Object.hasOwn(STATIC_ASSETS, asset) ? STATIC_ASSETS[asset] : undefined
	if (fixed) {
		send(res, fixed.type, fixed.body)
		return
	}
	if (asset === 'iframe' || asset === 'watch') {
		res.writeHead(200, { 'content-type': 'text/html' })
		res.end(fakePlayerPage(`<div data-testid="fake-player">Fake Stream player: ${video.uid}</div>`))
		return
	}
	if (asset.startsWith('thumbnails/')) {
		send(res, 'image/svg+xml', placeholderSvg('#334'))
		return
	}
	if (asset.startsWith('downloads/')) {
		res.writeHead(video.downloads.default?.status === 'ready' ? 200 : 404, {
			'content-type': 'video/mp4',
		})
		res.end()
		return
	}
	if (asset.startsWith('captions/')) {
		send(res, 'text/vtt', 'WEBVTT\n')
		return
	}
	res.writeHead(404)
	res.end()
}

const delivery: CloudflareHandler = async ({ method, res, state, url }) => {
	const match = /^\/delivery\/(?<id>[^/]+)\/(?<asset>.+)$/u.exec(url.pathname)
	if (match?.groups?.id === undefined || match.groups.asset === undefined || method !== 'GET') {
		return false
	}
	const resolved = resolveDelivery(state, decodeURIComponent(match.groups.id))
	if (typeof resolved === 'number') {
		res.writeHead(resolved, CORS)
		res.end(resolved === 401 ? 'Unauthorized' : 'Not Found')
		return true
	}
	await serveAsset(state, res, resolved, match.groups.asset)
	return true
}

export const DELIVERY_ROUTES: readonly CloudflareHandler[] = [delivery]
