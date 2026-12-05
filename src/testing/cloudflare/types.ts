import type { VideoStatus } from '../../core/status.js'
import type { CloudflareStreamOptions } from '../../providers/cloudflare/options.js'
import type {
	StreamAudioTrack,
	StreamCaption,
	StreamDownloads,
	StreamVideo,
	StreamVideoState,
} from '../../providers/cloudflare/types.js'
import type { FakeServerOptions } from '../types.js'

export type FakeCloudflareStreamOptions = {
	accountId?: string
	apiToken?: string
	/** @description Enforce Cloudflare's 256KiB tus chunk multiple. Default true. */
	enforceTusChunkMultiple?: boolean
} & FakeServerOptions

/** @description The options `cloudflareStream()` needs to talk to a fake running at `url`. */
export type FakeCloudflareProviderOptions = Pick<
	CloudflareStreamOptions,
	'accountId' | 'apiBaseUrl' | 'apiToken' | 'deliveryBaseUrl' | 'signingKey' | 'webhook'
>

/** @description The resolved options of a fake. */
export interface CloudflareFakeSettings {
	autoProcess: boolean
	enforceTusChunkMultiple: boolean
	hlsFixtureDir?: string
	port: number
	processingDelayMs: number
	publicUrl?: string
}

export const NEUTRAL_TO_STATE: Record<VideoStatus, StreamVideoState> = {
	error: 'error',
	processing: 'inprogress',
	queued: 'queued',
	ready: 'ready',
	waiting: 'pendingupload',
}

export type FakeVideo = StreamVideo & {
	audio: StreamAudioTrack[]
	captions: StreamCaption[]
	downloads: StreamDownloads
	uploadLength?: number
	uploadOffset: number
}

/**
 * @description Minutes a video was watched in one hour from one country, as Cloudflare's analytics
 * count them.
 */
export interface FakeMinutesViewed {
	country: string
	minutes: number
	/** @description Any time within the hour. */
	time: Date | string
	uid: string
}

/** @description Where an audio track's file came from (`POST …/audio/copy` `url`). */
export interface FakeAudioSource {
	assetId: string
	label: string
	trackId: string
	url: string
}
