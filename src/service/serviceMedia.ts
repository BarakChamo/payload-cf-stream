import type { PayloadRequest } from 'payload'

import type {
	AudioTrack,
	CaptionTrack,
	Downloads,
	DownloadType,
	VideoProvider,
} from '../core/provider.js'
import type { VideoDoc } from '../types.js'
import { addAudioTrack, audioOf, syncAudioTracks, updateAudioTrack } from './audio.js'
import {
	deleteCaption,
	generateCaption,
	publishCaptionSource,
	readCaptionSource,
	syncCaptions,
	uploadCaption,
} from './captions.js'
import { downloadsOf, storeDownloads } from './downloads.js'
import { ServicePlayback } from './servicePlayback.js'
import { hasCapability, refOf } from './shared.js'
import type { AudioTrackInput, AudioTrackPatch, SignedUrlArgs } from './types.js'

type CaptionResult = Promise<{ caption: CaptionTrack; captions: CaptionTrack[] }>
type AudioResult = Promise<{ audioTrack: AudioTrack; audioTracks: AudioTrack[] }>
export abstract class ServiceMedia extends ServicePlayback {
	// Captions & downloads

	/** @description Lists a video's caption tracks and mirrors them onto its document. */
	public async syncCaptions(doc: VideoDoc, req: PayloadRequest): Promise<CaptionTrack[]> {
		return syncCaptions(this.self, doc, req)
	}

	/** @description Uploads a WebVTT track. Resolves the new track and the video's full list. */
	public async uploadCaption(
		doc: VideoDoc,
		language: string,
		vtt: Blob | string,
		req: PayloadRequest,
	): CaptionResult {
		return uploadCaption(this.self, doc, { language, vtt }, req)
	}

	/**
	 * @description Stores a caption file in Payload's KV store and returns a signed URL that serves it without a
	 * session until it expires (`GET /api/<collection>/caption-source/<id>.vtt`). For providers that
	 * import captions from a URL (Mux).
	 */
	public async publishCaptionSource(
		language: string,
		vtt: Blob | string,
		req: PayloadRequest,
	): Promise<string> {
		return publishCaptionSource(this.self, { language, vtt }, req)
	}

	/**
	 * @description The caption file behind a signed caption-source URL, or null when the signature or
	 * expiry is wrong.
	 */
	// oxlint-disable-next-line eslint/class-methods-use-this -- public API method; it needs no instance state
	public async readCaptionSource(args: SignedUrlArgs, req: PayloadRequest): Promise<null | string> {
		return readCaptionSource(args, req)
	}

	/**
	 * @description Starts automatic caption generation. Resolves the new track and the video's full
	 * list.
	 */
	public async generateCaption(
		doc: VideoDoc,
		language: string,
		req: PayloadRequest,
	): CaptionResult {
		return generateCaption(this.self, doc, language, req)
	}

	public async deleteCaption(
		doc: VideoDoc,
		language: string,
		req: PayloadRequest,
	): Promise<CaptionTrack[]> {
		return deleteCaption(this.self, doc, language, req)
	}

	// Audio tracks

	/**
	 * @description Whether a provider's audio tracks are served (the provider has them and
	 * `audioTracks` isn't `false`).
	 */
	public audioTracksEnabled(provider: VideoProvider): boolean {
		return (
			this.options.audioTracks.enabled &&
			hasCapability(provider.capabilities.audioTracks) &&
			Boolean(provider.audioTracks)
		)
	}

	/** @description Lists a video's extra audio tracks and mirrors them onto its document. */
	public async syncAudioTracks(doc: VideoDoc, req: PayloadRequest): Promise<AudioTrack[]> {
		return syncAudioTracks(this.self, doc, req)
	}

	/**
	 * @description Adds an audio track the provider downloads from `url`, or from a file of
	 * `audioTracks.sourceCollection` (`source`: its id). Resolves the new track and the video's full
	 * list.
	 */
	public async addAudioTrack(
		doc: VideoDoc,
		input: AudioTrackInput,
		req: PayloadRequest,
	): AudioResult {
		return addAudioTrack(this.self, doc, input, req)
	}

	/**
	 * @description Renames a track or makes it the default (it can't be unset, only moved), as far as
	 * the provider allows.
	 */
	public async updateAudioTrack(
		doc: VideoDoc,
		trackId: string,
		patch: AudioTrackPatch,
		req: PayloadRequest,
	): AudioResult {
		return updateAudioTrack(this.self, doc, { patch, trackId }, req)
	}

	/** @description Deletes an extra audio track. Resolves the video's remaining tracks. */
	public async deleteAudioTrack(
		doc: VideoDoc,
		trackId: string,
		req: PayloadRequest,
	): Promise<AudioTrack[]> {
		await audioOf(this.self, doc).remove(refOf(doc), trackId)
		return this.syncAudioTracks(doc, req)
	}

	/** @description Reads a video's downloads and mirrors their state onto its document. */
	public async syncDownloads(doc: VideoDoc, req: PayloadRequest): Promise<Downloads> {
		return storeDownloads(this.self, doc, await downloadsOf(this.self, doc).list(refOf(doc)), req)
	}

	public async createDownload(
		doc: VideoDoc,
		type: DownloadType,
		req: PayloadRequest,
	): Promise<Downloads> {
		return storeDownloads(
			this.self,
			doc,
			await downloadsOf(this.self, doc).create(refOf(doc), type),
			req,
		)
	}

	public async deleteDownload(
		doc: VideoDoc,
		type: DownloadType,
		req: PayloadRequest,
	): Promise<Downloads> {
		await downloadsOf(this.self, doc).remove(refOf(doc), type)
		return this.syncDownloads(doc, req)
	}
}
