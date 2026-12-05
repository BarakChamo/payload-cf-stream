import type { PayloadRequest } from 'payload'

import type { VideoDoc, VideoPlayback } from '../types.js'
import { getPlayback, posterChoices, readStoryboard, tokenLifetime } from './playback.js'
import { ServiceSync } from './serviceSync.js'
import type { GetPlaybackOptions, SignedUrlArgs } from './types.js'

export abstract class ServicePlayback extends ServiceSync {
	// Playback

	/**
	 * @description Default lifetime of a playback token for a video, in seconds: `playback.expiresIn`, extended to
	 * outlast the video when `playback.coverDuration` is on (capped at the providers' maximum).
	 */
	public tokenLifetime(doc: Pick<VideoDoc, 'duration'>): number {
		return tokenLifetime(this.self, doc)
	}

	/**
	 * @description Builds playback URLs for a video document. Signed videos get a token when `sign` is true
	 * (the default), otherwise `urls` is null.
	 */
	public async getPlayback(doc: VideoDoc, opts: GetPlaybackOptions = {}): Promise<VideoPlayback> {
		return getPlayback(this.self, doc, opts, this.payload)
	}

	/**
	 * @description The generated storyboard behind a signed URL, as WebVTT: one cue per interval pointing at the
	 * provider's frame at that time. Null when the signature or expiry is wrong, or there's no video.
	 */
	public async readStoryboard(args: SignedUrlArgs, req: PayloadRequest): Promise<null | string> {
		return readStoryboard(this.self, args, req)
	}

	/**
	 * @description The thumbnails editors can choose as the poster, for providers that offer a choice
	 * (Bunny).
	 */
	public posterChoices(doc: VideoDoc): string[] {
		return posterChoices(this.self, doc)
	}
}
