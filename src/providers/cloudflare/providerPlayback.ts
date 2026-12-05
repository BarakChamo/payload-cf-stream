/** @description Playback URLs and signing of {@link CloudflareStreamProvider}. */
import type { PlaybackOptions, StoredAsset } from '../../core/provider.js'
import { nonEmpty } from '../guards.js'
import type { ResolvedCloudflareStreamOptions } from './options.js'
import type { CloudflareContext } from './providerUploads.js'
import { MAX_TOKEN_TTL_SECONDS, signStreamToken } from './signing.js'
import type { StreamAccessRule } from './types.js'
import type { PlaybackUrls } from './urls.js'
import {
	animatedThumbnailUrl,
	ANIMATED_POSTER_DEFAULTS,
	buildPlaybackUrls,
	extractCustomerCode,
} from './urls.js'

export type CloudflarePlaybackUrls = PlaybackUrls & { animated: string; poster: string }

const posterUrlOf = (poster: StoredAsset['poster'], animated: string): string | undefined => {
	if (poster?.mode === 'image') {
		return poster.imageUrl
	}
	return poster?.mode === 'animated' ? animated : undefined
}

/**
 * @description The playback URLs for a uid or signed token, with the editor's poster: an animated
 * clip (GIF) or an image, also passed to Cloudflare's player as `poster`. Still frames come from
 * Cloudflare's own `thumbnailTimestampPct`, so the default thumbnail already shows the chosen
 * frame.
 */
export const urlsFor = (
	options: ResolvedCloudflareStreamOptions,
	code: string,
	id: string,
	poster: StoredAsset['poster'],
): CloudflarePlaybackUrls => {
	const clip = poster?.mode === 'animated' ? poster.clip : { duration: 3, start: 0 }
	const animated = animatedThumbnailUrl(code, id, {
		...ANIMATED_POSTER_DEFAULTS,
		duration: clip.duration,
		time: clip.start,
	})
	const posterUrl = posterUrlOf(poster, animated)
	const urls = buildPlaybackUrls(code, id, {
		iframe:
			nonEmpty(posterUrl) === undefined
				? options.playback.iframe
				: { ...options.playback.iframe, poster: posterUrl },
		thumbnail: options.playback.thumbnail,
	})
	return { ...urls, animated, poster: posterUrl ?? urls.thumbnail }
}

const isAccessRuleList = (value: unknown): value is StreamAccessRule[] => Array.isArray(value)

/** @description Per-request access rules (`providerOptions.accessRules`), when given as a list. */
export const requestedAccessRules = (options: PlaybackOptions): StreamAccessRule[] | undefined => {
	const rules = options.providerOptions?.accessRules
	return isAccessRuleList(rules) ? rules : undefined
}

/** @description The signing key fields `signStreamToken` takes: the PEM, else the JWK. */
const signingKeyMaterial = (key: {
	jwk?: object | string
	pem?: string
}): { jwk: object | string } | { pem: string } => {
	if (key.pem !== undefined && key.pem !== '') {
		return { pem: key.pem }
	}
	if (key.jwk === undefined) {
		throw new Error('A Cloudflare Stream signing key requires either `pem` or `jwk`.')
	}
	return { jwk: key.jwk }
}

const stringOrUndefined = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description The customer code in any URL of a Cloudflare video payload. */
export const customerCodeOf = (video: object): null | string => {
	const playback: unknown = Reflect.get(video, 'playback')
	const hls: unknown =
		typeof playback === 'object' && playback !== null ? Reflect.get(playback, 'hls') : undefined
	return (
		extractCustomerCode(stringOrUndefined(hls)) ??
		extractCustomerCode(stringOrUndefined(Reflect.get(video, 'preview'))) ??
		extractCustomerCode(stringOrUndefined(Reflect.get(video, 'thumbnail')))
	)
}

/**
 * @description Creates a signed playback token (self-signed when a signing key is configured,
 * else via the /token API).
 */
export const signPlaybackToken = async (
	{ client, options }: CloudflareContext,
	uid: string,
	opts: { accessRules?: StreamAccessRule[]; downloadable?: boolean; expiresIn?: number },
): Promise<{ expiresAt: string; token: string }> => {
	const expiresIn = Math.min(opts.expiresIn ?? 3600, MAX_TOKEN_TTL_SECONDS)
	const accessRules = opts.accessRules ?? options.playback.accessRules
	const now = Math.floor(Date.now() / 1000)
	const expiresAt = new Date((now + expiresIn) * 1000).toISOString()
	if (options.signingKey) {
		const token = signStreamToken({
			accessRules,
			downloadable: opts.downloadable,
			expiresIn,
			keyId: options.signingKey.keyId,
			now,
			videoUID: uid,
			...signingKeyMaterial(options.signingKey),
		})
		return { expiresAt, token }
	}
	const token = await client.createToken(uid, {
		accessRules,
		downloadable: opts.downloadable,
		exp: now + expiresIn,
	})
	return { expiresAt, token }
}
