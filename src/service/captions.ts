import { randomBytes } from 'node:crypto'

import type { PayloadRequest } from 'payload'

import type { CaptionTrack, VideoProvider } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { validSignature } from './playback.js'
import type { DocData } from './shared.js'
import {
	configUrls,
	filled,
	httpError,
	ignore,
	PKG,
	refOf,
	signature,
	trimSlashes,
	unsupported,
} from './shared.js'
import type { SignedUrlArgs } from './types.js'

/**
 * @description KV key prefix and lifetime of caption files published for providers that fetch them
 * by URL.
 */
const CAPTION_SOURCE_KV_PREFIX = `${PKG}:caption-source:`
const CAPTION_SOURCE_TTL_SECONDS = 3600

interface CaptionSourceEntry {
	expires: number
	language: string
	text: string
}

type CaptionResult = Promise<{ caption: CaptionTrack; captions: CaptionTrack[] }>

/**
 * @description Writes a provider-mirrored field, only on changes: a write makes documents open in
 * the admin look stale.
 */
export const mirror = async (
	service: VideoService,
	doc: VideoDoc,
	data: DocData,
	current: unknown,
	req: PayloadRequest,
): Promise<void> => {
	if (JSON.stringify(Object.values(data)[0]) !== JSON.stringify(current)) {
		await service.updateDocSilently(doc.id, data, req)
	}
}

const captionsOf = (
	service: VideoService,
	doc: VideoDoc,
): NonNullable<VideoProvider['captions']> => {
	const provider = service.providerFor(doc)
	return provider.captions ?? unsupported(service.providers, provider, 'captions')
}

const captionRow = (c: CaptionTrack | NonNullable<VideoDoc['captions']>[number]) => ({
	generated: Boolean(c.generated),
	label: c.label ?? null,
	language: c.language,
	status: c.status ?? 'ready',
})

export const syncCaptions = async (
	service: VideoService,
	doc: VideoDoc,
	req: PayloadRequest,
): Promise<CaptionTrack[]> => {
	const captions = await captionsOf(service, doc).list(refOf(doc))
	await mirror(
		service,
		doc,
		{ captions: captions.map((c) => captionRow(c)) },
		(doc.captions ?? []).map((c) => captionRow(c)),
		req,
	)
	return captions
}

export const uploadCaption = async (
	service: VideoService,
	doc: VideoDoc,
	track: { language: string; vtt: Blob | string },
	req: PayloadRequest,
): CaptionResult => {
	const { language, vtt } = track
	const captions = captionsOf(service, doc)
	if (!captions.upload) {
		return unsupported(service.providers, service.providerFor(doc), 'uploading caption files')
	}
	const caption = await captions.upload(refOf(doc), language, vtt, {
		publicUrl: async () => service.publishCaptionSource(language, vtt, req),
	})
	return { caption, captions: await service.syncCaptions(doc, req) }
}

export const generateCaption = async (
	service: VideoService,
	doc: VideoDoc,
	language: string,
	req: PayloadRequest,
): CaptionResult => {
	const captions = captionsOf(service, doc)
	if (!captions.generate) {
		return unsupported(service.providers, service.providerFor(doc), 'generating captions')
	}
	const caption = await captions.generate(refOf(doc), language)
	return { caption, captions: await service.syncCaptions(doc, req) }
}

export const deleteCaption = async (
	service: VideoService,
	doc: VideoDoc,
	language: string,
	req: PayloadRequest,
): Promise<CaptionTrack[]> => {
	await captionsOf(service, doc).remove(refOf(doc), language)
	return service.syncCaptions(doc, req)
}

/** @description Drops expired caption files, so the store doesn't grow. */
const dropExpiredSources = async (req: PayloadRequest, now: number): Promise<void> => {
	const kv = req.payload.kv
	const keys = await kv.keys()
	for (const key of keys.filter((k) => k.startsWith(CAPTION_SOURCE_KV_PREFIX))) {
		const entry = await kv.get<CaptionSourceEntry>(key).catch(() => null)
		if (!entry || entry.expires < now) {
			await kv.delete(key).catch(ignore)
		}
	}
}

const requestOrigin = (req: PayloadRequest): string =>
	filled(req.url) ? new URL(req.url).origin : ''

export const publishCaptionSource = async (
	service: VideoService,
	source: { language: string; vtt: Blob | string },
	req: PayloadRequest,
): Promise<string> => {
	const { api, serverURL } = configUrls(req.payload)
	const base = filled(serverURL) ? serverURL : requestOrigin(req)
	if (!/^https?:\/\//u.test(base)) {
		throw httpError(
			500,
			`[${PKG}] set \`serverURL\` in your Payload config: the provider fetches caption files from it`,
		)
	}
	const now = Math.floor(Date.now() / 1000)
	await dropExpiredSources(req, now)
	const id = randomBytes(16).toString('hex')
	const expires = now + CAPTION_SOURCE_TTL_SECONDS
	const { language, vtt } = source
	const text = typeof vtt === 'string' ? vtt : await vtt.text()
	await req.payload.kv.set(CAPTION_SOURCE_KV_PREFIX + id, {
		expires,
		language,
		text,
	} satisfies CaptionSourceEntry)
	const sig = signature(req.payload.secret, 'caption-source', id, expires)
	return `${trimSlashes(base)}${api}/${service.collectionSlug}/caption-source/${id}.vtt?expires=${expires}&sig=${sig}`
}

export const readCaptionSource = async (
	args: SignedUrlArgs,
	req: PayloadRequest,
): Promise<null | string> => {
	const expires = Number(args.expires)
	if (
		!/^[a-f0-9]{32}$/u.test(args.id) ||
		!validSignature(req.payload.secret, 'caption-source', { expires, id: args.id, sig: args.sig })
	) {
		return null
	}
	const entry = await req.payload.kv.get<CaptionSourceEntry>(CAPTION_SOURCE_KV_PREFIX + args.id)
	return entry && entry.expires === expires ? entry.text : null
}
