/** @description Upload, patch and playback shapes exchanged with providers (see `./provider.ts`). */
import type { AssetSettings, ProviderRef } from './providerAssets.js'

export type UploadInput = {
	/** @description The Payload document being replaced, when known. */
	docId?: number | string
	filename?: string
	/**
	 * @description Lower the provider's maximum duration for this upload (Cloudflare reserves storage
	 * for it).
	 */
	maxDurationSeconds?: number
	/**
	 * @description The browser's origin, for providers that restrict the upload URL to it (Mux
	 * `cors_origin`).
	 */
	origin?: string
	/** @description File size in bytes. */
	size: number
} & AssetSettings

export type ImportInput = {
	/** @description Public http(s) URL the provider fetches the video from. */
	url: string
} & AssetSettings

export type ServerUploadInput = {
	file: Blob | Uint8Array
	filename?: string
} & AssetSettings

/**
 * @description How the browser sends the file. The admin uploader (and `useVideoUpload`) supports
 * all three.
 *
 * - `post`: one multipart POST of the file to `url` (field `fieldName`, default `file`), named
 *   `fileName` when set (default: the file's own name)
 * - `tus`: resumable tus upload, either to an upload that already exists (`uploadUrl`) or created by
 *   the client at `endpoint` with `headers` and `metadata`
 * - `put-chunked`: sequential `PUT` requests with `Content-Range` headers to `url`
 */
export type DirectUpload = (
	| {
			chunkMultiple?: number
			chunkSize: number
			headers?: Record<string, string>
			protocol: 'put-chunked'
			url: string
	  }
	| {
			chunkSize?: number
			endpoint?: string
			headers?: Record<string, string>
			metadata?: Record<string, string>
			protocol: 'tus'
			uploadUrl?: string
	  }
	| { fieldName?: string; fileName?: string; protocol: 'post'; url: string }
) & {
	/** @description The asset (or pending upload) the file belongs to. */
	ref: ProviderRef
}

export type UploadProtocol = DirectUpload['protocol']

/** @description Editable settings pushed to the provider when an editor saves a document. */
export interface AssetPatch {
	allowedOrigins?: string[]
	/**
	 * @description The poster, for providers that store it: one of their generated thumbnails
	 * (`choice`, 1-based) or an image the provider fetches (`imageUrl`). `null` restores the
	 * provider's default.
	 */
	poster?: { choice: number } | { imageUrl: string } | null
	meta?: Record<string, unknown>
	signedPlayback?: boolean
	/**
	 * @description The poster frame, in seconds. `null` clears it, restoring the provider's default
	 * frame (Mux: the middle of the video; Cloudflare: the first frame). Providers without
	 * `thumbnailTime` never get it.
	 */
	thumbnailTime?: null | number
	title?: string
}

export interface PlaybackOptions {
	/**
	 * @description Let the provider make network calls to sign (e.g. Cloudflare's /token API). False
	 * on reads.
	 */
	allowNetwork: boolean
	/** @description Include download permission in the token. */
	downloadable?: boolean
	/** @description Signed token lifetime in seconds, already capped at `maxTokenTtlSeconds`. */
	expiresIn: number
	/**
	 * @description Provider-specific signing options, passed through from `getPlayback()` (e.g.
	 * Cloudflare `accessRules`).
	 */
	providerOptions?: Record<string, unknown>
	/**
	 * @description False when the reader may not receive signed URLs: signed assets then return
	 * `urls: null`.
	 */
	sign: boolean
}

export interface PlaybackUrls {
	/**
	 * @description Animated preview (GIF/WebP), when the provider has one: the editor's clip when
	 * they chose one.
	 */
	animated?: string
	/** @description DASH manifest. Not every provider has one. */
	dash?: string
	/** @description MP4 download, when enabled for the video. */
	downloadMp4?: string
	hls: string
	/** @description The provider's embeddable player. */
	iframe: string
	/**
	 * @description The poster to show before playback: a still frame, an animated clip or the editor's own image,
	 * as chosen in the admin. Default: `thumbnail`.
	 */
	poster?: string
	/**
	 * @description Seek-preview thumbnails as a WebVTT thumbnails track (Vidstack, Plyr, Video.js, Media Chrome…):
	 * the provider's own, or one the plugin generates from frame thumbnails.
	 */
	storyboard?: string
	/**
	 * @description A still frame (the editor's frame, or the provider's default). Also for lists and
	 * social cards.
	 */
	thumbnail: string
	/** @description The provider's hosted watch page, when it has one. */
	watch?: string
}

export interface PlaybackResult {
	/** @description ISO timestamp when the signed token expires. */
	expiresAt?: string
	/**
	 * @description Mux Data environment key (public) for players that report to Mux Data with
	 * `mux-embed`.
	 */
	muxDataEnvKey?: string
	/** @description True when the URLs contain a signed token. */
	signed: boolean
	token?: string
	/**
	 * @description Null when the asset needs a signed token that the provider couldn't (or may not)
	 * create.
	 */
	urls: null | PlaybackUrls
}
