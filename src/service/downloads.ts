import type { PayloadRequest } from 'payload'

import type { Downloads, VideoProvider } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { mirror } from './captions.js'
import { unsupported } from './shared.js'

export const downloadsOf = (
	service: VideoService,
	doc: VideoDoc,
): NonNullable<VideoProvider['downloads']> => {
	const provider = service.providerFor(doc)
	return provider.downloads ?? unsupported(service.providers, provider, 'managing downloads')
}

/** @description Mirrors a video's download state onto its document. */
export const storeDownloads = async (
	service: VideoService,
	doc: VideoDoc,
	downloads: Downloads,
	req: PayloadRequest,
): Promise<Downloads> => {
	const next = {
		audio: downloads.audio?.status ?? null,
		audioPercent: downloads.audio?.percent ?? null,
		mp4: downloads.default?.status ?? null,
		mp4Percent: downloads.default?.percent ?? null,
	}
	const stored = doc.downloads ?? {}
	const current = {
		audio: stored.audio ?? null,
		audioPercent: stored.audioPercent ?? null,
		mp4: stored.mp4 ?? null,
		mp4Percent: stored.mp4Percent ?? null,
	}
	await mirror(service, doc, { downloads: next }, current, req)
	return downloads
}
