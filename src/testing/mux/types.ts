import type { VideoStatus } from '../../core/status.js'
import type { MuxVideoOptions } from '../../providers/mux/options.js'
import type {
	MuxAsset,
	MuxStaticRendition,
	MuxStaticRenditionResolution,
	MuxUpload,
} from '../../providers/mux/types.js'
import type { FakeServerOptions } from '../types.js'

export type FakeMuxOptions = {
	/** @description Enforce Mux's 256 KiB chunk multiple on resumable uploads. Default true. */
	enforceChunkMultiple?: boolean
	tokenId?: string
	tokenSecret?: string
} & FakeServerOptions

/** @description The options `muxVideo()` needs to talk to a fake running at `url`. */
export type FakeMuxProviderOptions = Pick<
	MuxVideoOptions,
	'apiBaseUrl' | 'delivery' | 'signingKey' | 'tokenId' | 'tokenSecret' | 'webhook'
>

/** @description The resolved options of a fake. */
export interface MuxFakeSettings {
	autoProcess: boolean
	enforceChunkMultiple: boolean
	hlsFixtureDir?: string
	port: number
	processingDelayMs: number
	publicUrl?: string
}

export type FakeUpload = MuxUpload & { received: number }

/**
 * @description Where a text or audio track's file came from (`POST …/tracks` `url`), for
 * assertions.
 */
export interface FakeMuxTrackSource {
	assetId: string
	label?: string
	language: string
	trackId: string
	type?: 'audio' | 'text'
	url: string
}

/** @description How the next request to a direct-upload URL fails. */
export type UploadFailure = 'disconnect' | number

export const NEUTRAL_TO_MUX: Record<VideoStatus, MuxAsset['status']> = {
	error: 'errored',
	processing: 'preparing',
	queued: 'preparing',
	ready: 'ready',
	waiting: 'preparing',
}

export type RenditionName = NonNullable<MuxStaticRendition['name']>

export const RENDITION_FILES: Partial<Record<MuxStaticRenditionResolution, RenditionName>> = {
	'audio-only': 'audio.m4a',
	highest: 'highest.mp4',
}
