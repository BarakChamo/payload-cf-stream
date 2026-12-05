import { timingSafeEqual } from 'node:crypto'

import type { Payload, PayloadRequest } from 'payload'

import { posterCapabilities } from '../core/provider.js'
import { buildStoryboardVtt } from '../core/storyboard.js'
import type { VideoService } from '../service.js'
import type { VideoDoc, VideoPlayback } from '../types.js'
import {
	configUrls,
	filled,
	httpError,
	missingMethod,
	nonZero,
	signature,
	storedAsset,
	trimSlashes,
} from './shared.js'
import type { GetPlaybackOptions, SignedUrlArgs } from './types.js'

/** @description Height of generated storyboard thumbnails, in pixels. */
const STORYBOARD_HEIGHT = 90

const nowSeconds = (): number => Math.floor(Date.now() / 1000)

export const tokenLifetime = (service: VideoService, doc: Pick<VideoDoc, 'duration'>): number => {
	const { coverDuration, expiresIn, maxTokenTtlSeconds } = service.options.playback
	const duration = typeof doc.duration === 'number' && doc.duration > 0 ? doc.duration : 0
	const covering =
		coverDuration !== false && duration > 0
			? Math.ceil(duration * coverDuration.factor + coverDuration.marginSeconds)
			: 0
	return Math.min(Math.max(expiresIn, covering), maxTokenTtlSeconds)
}

/**
 * @description Whether a signature over `scope`, `id` and `expires` (a Unix time in seconds, not
 * past) is valid.
 */
export const validSignature = (
	secret: string,
	scope: string,
	args: { expires: number; id: string; sig: string | undefined },
): boolean => {
	const { expires, id, sig } = args
	if (!Number.isInteger(expires) || expires < nowSeconds() || !filled(sig)) {
		return false
	}
	const expected = Buffer.from(signature(secret, scope, id, expires))
	const given = Buffer.from(sig)
	return given.length === expected.length && timingSafeEqual(given, expected)
}

/** @description A signed, expiring URL of the storyboard the plugin generates for a video. */
const storyboardUrl = (
	service: VideoService,
	doc: VideoDoc,
	payload: Payload,
	expiresIn: number,
): string => {
	const expires = nowSeconds() + Math.max(expiresIn, 3600)
	const id = String(doc.id)
	const sig = signature(payload.secret, 'storyboard', id, expires)
	const { api, serverURL } = configUrls(payload)
	return `${trimSlashes(serverURL)}${api}/${service.collectionSlug}/storyboard/${encodeURIComponent(id)}.vtt?expires=${expires}&sig=${sig}`
}

export const getPlayback = async (
	service: VideoService,
	doc: VideoDoc,
	opts: GetPlaybackOptions,
	attached: Payload | undefined,
): Promise<VideoPlayback> => {
	if (!filled(doc.assetId)) {
		throw httpError(409, 'This video has not been uploaded yet')
	}
	const provider = service.providerFor(doc)
	const maxTtl = provider.maxTokenTtlSeconds ?? service.options.playback.maxTokenTtlSeconds
	const expiresIn = Math.min(opts.expiresIn ?? service.tokenLifetime(doc), maxTtl)
	const result = await provider.playback(storedAsset(doc, doc.assetId), {
		allowNetwork: !(opts.localSigningOnly ?? false),
		downloadable: opts.downloadable,
		expiresIn,
		providerOptions: opts.providerOptions,
		sign: opts.sign !== false,
	})
	// Storyboards the plugin generates (from the provider's frame thumbnails) are served at a signed URL.
	const payload = opts.req?.payload ?? attached
	if (
		result.urls &&
		payload &&
		posterCapabilities(provider.capabilities).storyboard === 'generated' &&
		nonZero(doc.duration) &&
		(doc.readyToStream ?? false)
	) {
		result.urls = {
			...result.urls,
			storyboard: storyboardUrl(
				service,
				doc,
				payload,
				Math.min(opts.expiresIn ?? service.tokenLifetime(doc), maxTtl),
			),
		}
	}
	return {
		assetId: doc.assetId,
		...(filled(doc.playbackId) ? { playbackId: doc.playbackId } : {}),
		provider: provider.id,
		readyToStream: Boolean(doc.readyToStream),
		signedPlayback: Boolean(doc.signedPlayback),
		status: doc.status ?? null,
		...result,
	}
}

export const readStoryboard = async (
	service: VideoService,
	args: SignedUrlArgs,
	req: PayloadRequest,
): Promise<null | string> => {
	const expires = Number(args.expires)
	if (
		args.id === '' ||
		!validSignature(req.payload.secret, 'storyboard', { expires, id: args.id, sig: args.sig })
	) {
		return null
	}
	const doc = await service.findDoc(args.id, req).catch(() => null)
	if (
		!filled(doc?.assetId) ||
		!nonZero(doc.duration) ||
		!filled(doc.provider) ||
		!service.providers.has(doc.provider)
	) {
		return null
	}
	const { assetId, duration } = doc
	const provider = service.providerFor(doc)
	if (posterCapabilities(provider.capabilities).storyboard !== 'generated') {
		return null
	}
	const remaining = Math.max(0, expires - nowSeconds())
	const playback = await service.getPlayback(doc, {
		expiresIn: remaining > 0 ? remaining : undefined,
	})
	if (!playback.urls) {
		return null
	}
	const thumbnail = playback.urls.thumbnail
	if (provider.storyboardVtt) {
		return provider.storyboardVtt(storedAsset(doc, assetId), thumbnail)
	}
	return buildStoryboardVtt(duration, (seconds) =>
		provider.frameUrl
			? provider.frameUrl(thumbnail, seconds, { height: STORYBOARD_HEIGHT })
			: missingMethod('frameUrl'),
	)
}

export const posterChoices = (service: VideoService, doc: VideoDoc): string[] => {
	const provider = service.providerFor(doc)
	service.providers.require(
		provider,
		'choosing a generated poster',
		posterCapabilities(provider.capabilities).posterFrame === 'choices',
	)
	if (!filled(doc.assetId)) {
		throw httpError(409, 'This video has not been uploaded yet')
	}
	return provider.posterChoices
		? provider.posterChoices(storedAsset(doc, doc.assetId))
		: missingMethod('posterChoices')
}
