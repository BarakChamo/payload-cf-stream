/** @description Playback URLs and token signing of {@link MuxVideoProvider}. */
import type { PlaybackOptions, PlaybackResult, StoredAsset } from '../../core/provider.js'
import { nonEmpty } from '../guards.js'
import { currentPlaybackId, findStaticRendition, usesLegacyMp4Support } from './mapping.js'
import type { ResolvedMuxVideoOptions } from './options.js'
import type { MuxContext } from './providerShared.js'
import { PKG, storedAsset } from './providerShared.js'
import type { MuxAudience } from './signing.js'
import { signMuxToken } from './signing.js'
import type { MuxAnimatedOptions, MuxPlaybackTokens, MuxPlaybackUrlOptions } from './urls.js'
import { buildMuxPlaybackUrls } from './urls.js'

type MuxPlaybackUrls = ReturnType<typeof buildMuxPlaybackUrls>

const tokenClaims = (claims: object): Record<string, number | string> =>
	Object.fromEntries(
		Object.entries(claims).filter(
			(e): e is [string, number | string] => typeof e[1] === 'string' || typeof e[1] === 'number',
		),
	)

/** @description Signs one token per audience for a signed playback id. Requires `signingKey`. */
export const signTokens = (
	options: ResolvedMuxVideoOptions,
	playbackId: string,
	expiresIn: number,
	overrides: { animated?: MuxAnimatedOptions },
): MuxPlaybackTokens => {
	const key = options.signingKey
	if (!key) {
		throw new Error(
			`[${PKG}] mux: signed playback needs a signing key (\`signingKey\`, or MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE)`,
		)
	}
	const { animated, playbackRestrictionId, thumbnail } = options.playback
	const restrictionId = nonEmpty(playbackRestrictionId)
	const restriction = restrictionId === undefined ? {} : { playback_restriction_id: restrictionId }
	const sign = (type: MuxAudience, claims: object = {}): string =>
		signMuxToken({
			claims: tokenClaims({ ...claims, ...restriction }),
			expiresIn,
			keyId: key.keyId,
			playbackId,
			privateKey: key.privateKey,
			type,
		})
	return {
		gif: sign('gif', overrides.animated ?? animated),
		storyboard: sign('storyboard'),
		thumbnail: sign('thumbnail', thumbnail),
		video: sign('video'),
	}
}

const playbackIdFor = async (
	{ client }: MuxContext,
	asset: StoredAsset,
	allowNetwork: boolean,
): Promise<null | string> => {
	const known = nonEmpty(asset.playbackId)
	if (known !== undefined) {
		return known
	}
	const stored = storedAsset(asset.providerData)
	const fromStored = stored?.playback_ids ? currentPlaybackId(stored) : null
	if (nonEmpty(fromStored) !== undefined || !allowNetwork) {
		return fromStored
	}
	return currentPlaybackId(await client.getAsset(asset.assetId))
}

const posterUrlOf = (poster: StoredAsset['poster'], urls: MuxPlaybackUrls): string | undefined => {
	if (poster?.mode === 'image') {
		return poster.imageUrl
	}
	return poster?.mode === 'animated' ? urls.animated : undefined
}

/** @description The editor's clip as Mux animated options (WebP, a fraction of the GIF's size). */
const clipOf = (
	options: ResolvedMuxVideoOptions,
	poster: StoredAsset['poster'],
): MuxAnimatedOptions | undefined =>
	poster?.mode === 'animated'
		? {
				...options.playback.animated,
				end: poster.clip.start + poster.clip.duration,
				start: poster.clip.start,
			}
		: undefined

/**
 * @description Assets on the deprecated `mp4_support` serve e.g. `capped-1080p.mp4` instead of
 * `highest.mp4`.
 */
const mp4FileOf = (asset: StoredAsset, mp4: boolean): string | undefined => {
	const stored = storedAsset(asset.providerData)
	return mp4 && stored && usesLegacyMp4Support(stored)
		? findStaticRendition(stored, 'default')?.name
		: undefined
}

export const playback = async (
	context: MuxContext,
	asset: StoredAsset,
	options: PlaybackOptions,
): Promise<PlaybackResult> => {
	const { options: muxOptions } = context
	const mp4 = asset.downloads?.mp4 === 'ready'
	const poster = asset.poster
	const clip = clipOf(muxOptions, poster)
	const base: MuxPlaybackUrlOptions = {
		animated: clip ?? muxOptions.playback.animated,
		animatedFormat: clip ? 'webp' : undefined,
		bases: muxOptions.delivery,
		mp4,
		mp4File: mp4FileOf(asset, mp4),
		thumbnail: muxOptions.playback.thumbnail,
	}
	if (asset.signedPlayback && !(options.sign && muxOptions.signingKey)) {
		return { signed: false, urls: null }
	}
	const playbackId = nonEmpty(await playbackIdFor(context, asset, options.allowNetwork))
	if (playbackId === undefined) {
		return { signed: false, urls: null }
	}
	// Mux's player shows a custom poster (an animated clip or the editor's image) when given one.
	const withPoster = (urls: MuxPlaybackUrls, tokens?: MuxPlaybackTokens) => {
		const posterUrl = nonEmpty(posterUrlOf(poster, urls))
		const final =
			posterUrl === undefined
				? urls
				: buildMuxPlaybackUrls(playbackId, { ...base, poster: posterUrl, tokens })
		return { ...final, poster: posterUrl ?? final.thumbnail }
	}
	const envKey = nonEmpty(muxOptions.data.envKey)
	const data = envKey === undefined ? {} : { muxDataEnvKey: envKey }
	if (!asset.signedPlayback) {
		return { ...data, signed: false, urls: withPoster(buildMuxPlaybackUrls(playbackId, base)) }
	}
	const expiresAt = new Date(
		(Math.floor(Date.now() / 1000) + options.expiresIn) * 1000,
	).toISOString()
	const tokens = signTokens(muxOptions, playbackId, options.expiresIn, { animated: clip })
	return {
		...data,
		expiresAt,
		signed: true,
		token: tokens.video,
		urls: withPoster(buildMuxPlaybackUrls(playbackId, { ...base, tokens }), tokens),
	}
}
