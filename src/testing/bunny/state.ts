/** @description The state of a fake Bunny Stream server and the logic its routes share. */
import { randomUUID } from 'node:crypto'

import type { VideoStatus } from '../../core/status.js'
import { NEUTRAL_TO_BUNNY_WEBHOOK_STATUS } from '../../providers/bunny/mapping.js'
import type { BunnyVideo, BunnyWebhookPayload } from '../../providers/bunny/types.js'
import {
	BUNNY_ISSUE_CODES,
	BUNNY_VIDEO_STATUS,
	BUNNY_WEBHOOK_STATUS,
} from '../../providers/bunny/types.js'
import { bunnyWebhookHeaders } from '../../providers/bunny/webhook.js'
import { FakeServerHost, ignoreDeliveryFailure } from '../shared/http.js'
import type { FakeRequestLog } from '../types.js'
import type { BunnyFakeSettings, FakeBunnyLibrary, FakeVideo } from './types.js'

/** @description Bunny's dates have no time zone. */
const bunnyNow = (): string => new Date().toISOString().replace(/Z$/u, '')

export const publicVideo = (video: FakeVideo): BunnyVideo => {
	const { captionFiles: _c, upload: _u, ...rest } = video
	return rest
}

const NEUTRAL_BY_STATUS = new Map<number, VideoStatus>([
	[BUNNY_VIDEO_STATUS.Finished, 'ready'],
	[BUNNY_VIDEO_STATUS.Error, 'error'],
	[BUNNY_VIDEO_STATUS.UploadFailed, 'error'],
	[BUNNY_VIDEO_STATUS.Created, 'waiting'],
	[BUNNY_VIDEO_STATUS.Uploaded, 'queued'],
])

/** @description The neutral status of a video, for webhooks. */
const neutralStatus = (video: FakeVideo): VideoStatus =>
	NEUTRAL_BY_STATUS.get(video.status) ?? 'processing'

const errorMessages = (error: { code?: string; message?: string } | undefined) => {
	const issueCode = Math.max(0, (BUNNY_ISSUE_CODES as readonly string[]).indexOf(error?.code ?? ''))
	return [
		{
			issueCode,
			level: 3,
			message: error?.message ?? 'Encoding failed',
			timeStamp: bunnyNow(),
			value: issueCode ? '' : (error?.code ?? ''),
		},
	]
}

export class BunnyState {
	public readonly host: FakeServerHost
	public readonly library: FakeBunnyLibrary
	public readonly requests: FakeRequestLog[] = []
	public readonly sentWebhooks: BunnyWebhookPayload[] = []
	public readonly settings: BunnyFakeSettings
	public readonly videos = new Map<string, FakeVideo>()

	public constructor(settings: BunnyFakeSettings) {
		this.settings = settings
		this.host = new FakeServerHost(settings.port, settings.publicUrl)
		this.library = this.defaultLibrary()
	}

	public get baseUrl(): string {
		return this.host.baseUrl
	}

	public defaultLibrary(): FakeBunnyLibrary {
		return {
			heatmap: true,
			mp4Fallback: false,
			tokenAuth: false,
			webhookSecret: this.settings.readOnlyApiKey,
			webhookUrl: null,
		}
	}

	public reset(): void {
		this.videos.clear()
		this.requests.length = 0
		this.sentWebhooks.length = 0
		Object.assign(this.library, this.defaultLibrary())
	}

	public schedule(fn: () => void, delay: number): void {
		this.host.schedule(fn, delay)
	}

	public mustGet(guid: string): FakeVideo {
		const video = this.videos.get(guid)
		if (!video) {
			throw new Error(`FakeBunnyStream: unknown video ${guid}`)
		}
		return video
	}

	public newVideo(title: string, partial: Partial<BunnyVideo> = {}): FakeVideo {
		const guid = partial.guid ?? randomUUID()
		const video: FakeVideo = {
			availableResolutions: null,
			averageWatchTime: 0,
			captionFiles: new Map(),
			captions: [],
			collectionId: null,
			dateUploaded: bunnyNow(),
			encodeProgress: 0,
			framerate: 0,
			hasMP4Fallback: false,
			height: 0,
			isPublic: false,
			length: 0,
			metaTags: [],
			outputCodecs: 'x264',
			status: BUNNY_VIDEO_STATUS.Created,
			storageSize: 0,
			thumbnailCount: 0,
			thumbnailFileName: 'thumbnail.jpg',
			totalWatchTime: 0,
			transcodingMessages: [],
			videoLibraryId: Number(this.settings.libraryId),
			views: 0,
			width: 0,
			...partial,
			guid,
			title: title === '' ? guid : title,
		}
		this.videos.set(guid, video)
		return video
	}

	public markReady(video: FakeVideo): void {
		video.status = BUNNY_VIDEO_STATUS.Finished
		video.encodeProgress = 100
		video.length = video.length > 0 ? video.length : 5
		video.width = 1280
		video.height = 720
		video.framerate = 30
		video.availableResolutions = '240p,360p,720p'
		video.thumbnailCount = 5
		video.storageSize ||= 1024
		video.hasMP4Fallback = this.library.mp4Fallback
	}

	public setStatus(
		assetId: string,
		status: VideoStatus,
		error?: { code?: string; message?: string },
	): void {
		const video = this.mustGet(assetId)
		video.transcodingMessages = []
		if (status === 'ready') {
			this.markReady(video)
			return
		}
		if (status === 'error') {
			video.status = BUNNY_VIDEO_STATUS.Error
			video.transcodingMessages = errorMessages(error)
			return
		}
		const next = {
			processing: { encodeProgress: 50, status: BUNNY_VIDEO_STATUS.Transcoding },
			queued: { encodeProgress: 0, status: BUNNY_VIDEO_STATUS.Uploaded },
			waiting: { encodeProgress: 0, status: BUNNY_VIDEO_STATUS.Created },
		}[status]
		video.status = next.status
		video.encodeProgress = next.encodeProgress
	}

	/** @description Finishes the upload of a video still waiting for its bytes; returns its id. */
	public simulateUpload(guid: string): string {
		const video = this.mustGet(guid)
		if (video.status === BUNNY_VIDEO_STATUS.Created) {
			video.storageSize = video.upload?.length ?? 1
			this.onUploaded(video)
		}
		return video.guid
	}

	public onUploaded(video: FakeVideo): void {
		video.status = BUNNY_VIDEO_STATUS.Uploaded
		video.encodeProgress = 0
		void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Queued)
		if (!this.settings.autoProcess) {
			return
		}
		const delay = this.settings.processingDelayMs
		this.schedule(() => {
			if (!this.videos.has(video.guid) || video.status !== BUNNY_VIDEO_STATUS.Uploaded) {
				return
			}
			video.status = BUNNY_VIDEO_STATUS.Transcoding
			video.encodeProgress = 50
			void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Encoding)
			this.schedule(() => {
				if (!this.videos.has(video.guid) || video.status !== BUNNY_VIDEO_STATUS.Transcoding) {
					return
				}
				this.markReady(video)
				void this.sendWebhook(video, BUNNY_WEBHOOK_STATUS.Finished)
			}, delay / 2)
		}, delay / 2)
	}

	public webhookPayload(
		video: FakeVideo,
		status?: number,
		overrides: Partial<BunnyWebhookPayload> = {},
	): BunnyWebhookPayload {
		return {
			EventId: randomUUID(),
			IsLiveStreamWebhook: false,
			Status: status ?? NEUTRAL_TO_BUNNY_WEBHOOK_STATUS[neutralStatus(video)],
			Timestamp: bunnyNow(),
			VideoGuid: video.guid,
			VideoLibraryId: Number(this.settings.libraryId),
			...overrides,
		}
	}

	public async sendWebhook(video: FakeVideo, status: number): Promise<void> {
		const url = this.library.webhookUrl
		if (url === null || url === '') {
			return
		}
		const payload = this.webhookPayload(video, status)
		this.sentWebhooks.push(payload)
		const body = JSON.stringify(payload)
		await fetch(url, {
			body,
			headers: bunnyWebhookHeaders(this.library.webhookSecret, body),
			method: 'POST',
		}).catch(ignoreDeliveryFailure)
	}
}
