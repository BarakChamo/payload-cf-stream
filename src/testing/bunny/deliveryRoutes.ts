/**
 * @description The embed player (`/embed/:libraryId/:guid`) and the library CDN (`/cdn/:guid/:file`,
 * optionally behind `/bcdn_token=…/`), with token authentication when the library has it on.
 */
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import nodePath from 'node:path'

import {
	embedViewToken,
	hexEquals,
	parseDirectoryToken,
	verifyCdnToken,
} from '../../providers/bunny/signing.js'
import {
	fakePlayerPage,
	fixtureContentType,
	placeholderSvg,
	STUB_PLAYLIST,
} from '../shared/http.js'
import { sendPlain } from './http.js'
import type { BunnyHandler } from './http.js'
import type { BunnyState } from './state.js'
import type { FakeVideo } from './types.js'

const IMAGE = placeholderSvg('#433')

/** @description True when the embed URL carries a valid, unexpired view token. */
const validEmbedToken = (state: BunnyState, url: URL, video: FakeVideo): boolean => {
	const expires = Number(url.searchParams.get('expires'))
	const token = url.searchParams.get('token') ?? ''
	const tokenKey = state.settings.embedTokenKey
	const expected = embedViewToken({ expires, tokenKey, videoId: video.guid })
	return expires >= Math.floor(Date.now() / 1000) && hexEquals(token, expected)
}

const html = (res: ServerResponse, status: number, body: string): true => {
	res.writeHead(status, { 'content-type': 'text/html' })
	res.end(body)
	return true
}

const embed: BunnyHandler = async ({ method, res, state, url }) => {
	const match = /^\/embed\/(?<library>[^/]+)\/(?<guid>[^/]+)$/u.exec(url.pathname)
	const { guid, library } = match?.groups ?? {}
	if (guid === undefined || library === undefined || method !== 'GET') {
		return false
	}
	const video =
		library === state.settings.libraryId ? state.videos.get(decodeURIComponent(guid)) : undefined
	if (!video) {
		return html(res, 404, 'Video not found')
	}
	if (state.library.tokenAuth && !validEmbedToken(state, url, video)) {
		return html(res, 403, 'Token authentication failed')
	}
	const autoplay = url.searchParams.get('autoplay') ?? ''
	return html(
		res,
		200,
		fakePlayerPage(
			`<div data-testid="fake-player" data-autoplay="${autoplay}">Fake Bunny player: ${video.guid}</div>`,
		),
	)
}

/** @description Token authentication on the CDN. Returns the real path, or an HTTP status. */
const checkCdn = (state: BunnyState, url: URL): number | string => {
	const directory = parseDirectoryToken(url.pathname)
	const path = directory?.path ?? url.pathname
	if (!state.library.tokenAuth) {
		return path
	}
	const params = new URLSearchParams([...(directory?.params ?? []), ...url.searchParams])
	const decoded = decodeURIComponent(path)
	return verifyCdnToken(state.settings.cdnTokenKey, decoded, params).ok ? path : 403
}

const serveFixture = async (
	state: BunnyState,
	res: ServerResponse,
	file: string,
): Promise<true> => {
	const type = fixtureContentType(file)
	const dir = state.settings.hlsFixtureDir
	if (dir === undefined || dir === '') {
		return file === 'video.m3u8'
			? sendPlain(res, 200, STUB_PLAYLIST, { 'content-type': type })
			: sendPlain(res, 404)
	}
	try {
		const body = await readFile(nodePath.join(dir, file))
		return sendPlain(res, 200, body, { 'content-type': type })
	} catch {
		return sendPlain(res, 404, 'Not Found')
	}
}

/** @description `play_{height}p.mp4`: there when the video has MP4 fallback in that resolution. */
const serveMp4 = (res: ServerResponse, video: FakeVideo, height: string): true => {
	const available = (video.availableResolutions ?? '').split(',').includes(`${height}p`)
	return sendPlain(res, video.hasMP4Fallback && available ? 200 : 404, undefined, {
		'content-type': 'video/mp4',
	})
}

const serveFile = async (
	state: BunnyState,
	res: ServerResponse,
	video: FakeVideo,
	file: string,
): Promise<true> => {
	const height = /^play_(?<height>\d+)p\.mp4$/u.exec(file)?.groups?.height
	if (height !== undefined) {
		return serveMp4(res, video, height)
	}
	if (/^(?:thumbnail(?:_\w+)?\.jpg|preview\.(?:webp|gif)|seek\/_\d+\.jpg)$/u.test(file)) {
		return sendPlain(res, 200, IMAGE, { 'content-type': 'image/svg+xml' })
	}
	const caption = /^captions\/(?<lang>[^/]+)\.vtt$/u.exec(file)?.groups?.lang
	if (caption !== undefined) {
		const content = video.captionFiles.get(decodeURIComponent(caption))
		const found = content !== undefined && content !== ''
		return sendPlain(res, found ? 200 : 404, content ?? '', { 'content-type': 'text/vtt' })
	}
	if (file === 'playlist.m3u8') {
		return serveFixture(state, res, 'video.m3u8')
	}
	if (/^[\w-]+\.(?:m3u8|m4s|mp4)$/u.test(file)) {
		return serveFixture(state, res, file)
	}
	return sendPlain(res, 404)
}

const cdn: BunnyHandler = async ({ method, res, state, url }) => {
	if (!url.pathname.startsWith('/cdn/') && !url.pathname.startsWith('/bcdn_token=')) {
		return false
	}
	const checked = checkCdn(state, url)
	if (typeof checked === 'number') {
		return sendPlain(res, checked, 'Forbidden')
	}
	const match = /^\/cdn\/(?<guid>[^/]+)\/(?<file>.+)$/u.exec(checked)
	const { file, guid } = match?.groups ?? {}
	const video = guid === undefined ? undefined : state.videos.get(decodeURIComponent(guid))
	if (file === undefined || !video || method !== 'GET') {
		return sendPlain(res, 404, 'Not Found')
	}
	return serveFile(state, res, video, file)
}

export const DELIVERY_ROUTES: readonly BunnyHandler[] = [embed, cdn]
