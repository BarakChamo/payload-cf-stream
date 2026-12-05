/** @description The state of a fake Cloudflare Stream server and the logic its routes share. */
import { randomBytes } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import type {
	StreamVideo,
	StreamVideoState,
	StreamWatermark,
} from '../../providers/cloudflare/types.js'
import { createWebhookSignatureHeader } from '../../providers/cloudflare/webhook.js'
import { FakeServerHost, ignoreDeliveryFailure, isRecord } from '../shared/http.js'
import type { FakeRequestLog } from '../types.js'
import type {
	CloudflareFakeSettings,
	FakeAudioSource,
	FakeMinutesViewed,
	FakeVideo,
} from './types.js'

export const randomUid = (): string => randomBytes(16).toString('hex')

/** @description A video as the API returns it (without the fake's bookkeeping). */
export const publicVideo = (video: FakeVideo): StreamVideo => {
	const {
		audio: _a,
		captions: _c,
		downloads: _d,
		uploadLength: _l,
		uploadOffset: _o,
		...rest
	} = video
	return rest
}

const markReady = (video: FakeVideo): void => {
	const now = new Date().toISOString()
	video.status = { pctComplete: '100.000000', state: 'ready' }
	video.readyToStream = true
	video.readyToStreamAt = now
	video.duration = video.duration !== undefined && video.duration > 0 ? video.duration : 5
	video.input = { height: 720, width: 1280 }
	video.uploaded ??= now
	video.modified = now
}

const isStringArray = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((v) => typeof v === 'string')

function applyScalarSettings(video: FakeVideo, body: Record<string, unknown>): void {
	if (typeof body.requireSignedURLs === 'boolean') {
		video.requireSignedURLs = body.requireSignedURLs
	}
	if (Array.isArray(body.allowedOrigins)) {
		// Stored as sent, like the API echoes it back.
		video.allowedOrigins = isStringArray(body.allowedOrigins)
			? body.allowedOrigins
			: body.allowedOrigins.map(String)
	}
	if (typeof body.thumbnailTimestampPct === 'number') {
		video.thumbnailTimestampPct = body.thumbnailTimestampPct
	}
	if (isRecord(body.meta)) {
		video.meta = body.meta
	}
	if (typeof body.creator === 'string') {
		video.creator = body.creator
	}
	if (typeof body.maxDurationSeconds === 'number') {
		video.maxDurationSeconds = body.maxDurationSeconds
	}
	if (body.scheduledDeletion !== undefined) {
		video.scheduledDeletion =
			typeof body.scheduledDeletion === 'string' ? body.scheduledDeletion : null
	}
}

export class CloudflareState {
	public accountId: string
	public apiToken: string
	public readonly audioSources: FakeAudioSource[] = []
	public denyAnalytics = false
	public readonly host: FakeServerHost
	/** @description Private key of the key the fake mints `POST …/token` tokens with. */
	public internalKey: KeyObject | undefined
	public readonly keys = new Map<string, KeyObject>()
	public readonly minutesViewed: FakeMinutesViewed[] = []
	public readonly requests: FakeRequestLog[] = []
	public readonly settings: CloudflareFakeSettings
	public readonly videos = new Map<string, FakeVideo>()
	public readonly watermarks = new Map<string, StreamWatermark>()
	public webhook: { notificationUrl: string; secret: string } | null = null

	public constructor(accountId: string, apiToken: string, settings: CloudflareFakeSettings) {
		this.accountId = accountId
		this.apiToken = apiToken
		this.settings = settings
		this.host = new FakeServerHost(settings.port, settings.publicUrl)
	}

	public get baseUrl(): string {
		return this.host.baseUrl
	}

	public get deliveryBaseUrl(): string {
		return `${this.host.baseUrl}/delivery`
	}

	public reset(): void {
		this.videos.clear()
		this.audioSources.length = 0
		this.watermarks.clear()
		this.requests.length = 0
		this.webhook = null
		this.keys.clear()
		this.minutesViewed.length = 0
		this.denyAnalytics = false
	}

	public schedule(fn: () => void, delay: number): void {
		this.host.schedule(fn, delay)
	}

	public mustGet(uid: string): FakeVideo {
		const video = this.videos.get(uid)
		if (!video) {
			throw new Error(`FakeCloudflareStream: unknown video ${uid}`)
		}
		return video
	}

	public newVideo(state: StreamVideoState, partial: Partial<StreamVideo> = {}): FakeVideo {
		const uid = partial.uid ?? randomUid()
		const now = new Date().toISOString()
		const delivery = this.deliveryBaseUrl
		const { playback: _ignored, ...settings } = partial
		const video: FakeVideo = {
			allowedOrigins: [],
			audio: [],
			captions: [],
			created: now,
			creator: null,
			downloads: {},
			duration: -1,
			input: { height: -1, width: -1 },
			maxDurationSeconds: null,
			meta: {},
			modified: now,
			playback: {
				dash: `${delivery}/${uid}/manifest/video.mpd`,
				hls: `${delivery}/${uid}/manifest/video.m3u8`,
			},
			preview: `${delivery}/${uid}/watch`,
			readyToStream: false,
			readyToStreamAt: null,
			requireSignedURLs: false,
			scheduledDeletion: null,
			size: 0,
			thumbnail: `${delivery}/${uid}/thumbnails/thumbnail.jpg`,
			thumbnailTimestampPct: 0,
			uploaded: null,
			uploadExpiry: null,
			uploadOffset: 0,
			...settings,
			status: { pctComplete: '0.000000', state, ...partial.status },
			uid,
		}
		this.videos.set(uid, video)
		return video
	}

	public addVideo(partial: Partial<StreamVideo> = {}): FakeVideo {
		const video = this.newVideo(partial.status?.state ?? 'ready', partial)
		if (video.status?.state === 'ready') {
			markReady(video)
		}
		return video
	}

	public setState(
		uid: string,
		state: StreamVideoState,
		error?: { code?: string; text?: string },
	): FakeVideo {
		const video = this.mustGet(uid)
		if (state === 'ready') {
			markReady(video)
		} else {
			video.readyToStream = false
			video.status = {
				pctComplete: state === 'inprogress' ? '50.000000' : '0.000000',
				state,
				...(error ? { errorReasonCode: error.code, errorReasonText: error.text } : {}),
			}
		}
		video.modified = new Date().toISOString()
		return video
	}

	/** @description Finishes the upload of a video still waiting for its bytes; returns its id. */
	public simulateUpload(uid: string): string {
		const video = this.mustGet(uid)
		if (video.status?.state === 'pendingupload') {
			video.size = video.uploadLength ?? 1
			video.uploadOffset = video.size
			this.onUploaded(video)
		}
		return video.uid
	}

	public onUploaded(video: FakeVideo): void {
		video.uploaded = new Date().toISOString()
		video.status = { pctComplete: '0.000000', state: 'queued' }
		if (!this.settings.autoProcess) {
			return
		}
		const delay = this.settings.processingDelayMs
		// Each automatic step only runs if nothing (e.g. a test's setState) moved the video meanwhile.
		this.schedule(() => {
			if (!this.videos.has(video.uid) || video.status?.state !== 'queued') {
				return
			}
			video.status = { pctComplete: '50.000000', state: 'inprogress' }
			this.schedule(() => {
				if (!this.videos.has(video.uid) || video.status?.state !== 'inprogress') {
					return
				}
				markReady(video)
				void this.sendWebhook(video)
			}, delay / 2)
		}, delay / 2)
	}

	public async sendWebhook(video: FakeVideo): Promise<void> {
		if (!this.webhook) {
			return
		}
		const body = JSON.stringify(publicVideo(video))
		await fetch(this.webhook.notificationUrl, {
			body,
			headers: {
				'content-type': 'application/json',
				'webhook-signature': createWebhookSignatureHeader(this.webhook.secret, body),
			},
			method: 'POST',
		}).catch(ignoreDeliveryFailure)
	}

	/** @description Applies the settings of a create/update request body to a video. */
	public applySettings(video: FakeVideo, body: Record<string, unknown>): void {
		applyScalarSettings(video, body)
		const { watermark } = body
		if (isRecord(watermark) && typeof watermark.uid === 'string') {
			video.watermark = this.watermarkFor(watermark.uid)
		}
		video.modified = new Date().toISOString()
	}

	/**
	 * @description A video's `watermark`: the whole profile, as Cloudflare returns it (just the uid
	 * for unknown ones).
	 */
	public watermarkFor(uid: string): StreamVideo['watermark'] {
		return { ...this.watermarks.get(uid), uid }
	}
}
