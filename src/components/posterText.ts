import type { posterCapabilities } from '../core/provider.js'
import { formatDuration } from './format.js'
import type { VideoT } from './useT.js'

export type PosterMode = 'animated' | 'frame' | 'image'
export type PosterCaps = ReturnType<typeof posterCapabilities>

/** @description A position with tenths of a second: `1:05.3`. */
export const precise = (seconds: number) =>
	`${formatDuration(Math.floor(seconds))}${(seconds % 1).toFixed(1).slice(1)}`

/** @description The clip length in seconds; unset (or zero) means the 3-second default. */
export const clipLength = (seconds: null | number | undefined): number =>
	seconds === null || seconds === undefined || seconds === 0 || Number.isNaN(seconds) ? 3 : seconds

/** @description The poster types this provider (and the plugin's options) offer, as tabs. */
export const posterModes = (
	t: VideoT,
	caps: PosterCaps,
	imageCollection: string | undefined,
): { label: string; value: PosterMode }[] => [
	...(caps.posterFrame === false
		? []
		: [{ label: t('payload-video-streaming:posterModeFrame'), value: 'frame' as const }]),
	...(caps.animatedPoster === false
		? []
		: [{ label: t('payload-video-streaming:posterModeAnimated'), value: 'animated' as const }]),
	...(imageCollection !== undefined && imageCollection !== ''
		? [{ label: t('payload-video-streaming:posterModeImage'), value: 'image' as const }]
		: []),
]

/** @description The hint under the tabs: how to pick a poster of the active type. */
export const posterHint = (
	t: VideoT,
	{
		activeMode,
		caps,
		clipDuration,
		clipStart,
		providerName,
		time,
	}: {
		activeMode: PosterMode
		caps: PosterCaps
		clipDuration: null | number | undefined
		clipStart: null | number | undefined
		providerName: string
		time: null | number | undefined
	},
): string => {
	if (activeMode === 'frame' && caps.posterFrame === 'time') {
		const chosen =
			typeof time === 'number'
				? ` ${t('payload-video-streaming:posterChosen', { time: precise(time) })}`
				: ''
		return `${t('payload-video-streaming:posterHintFrame')}${chosen}`
	}
	if (activeMode === 'frame' && caps.posterFrame === 'choices') {
		return t('payload-video-streaming:posterHintChoices', { provider: providerName })
	}
	if (activeMode === 'animated' && caps.animatedPoster === 'clip') {
		const chosen =
			typeof clipStart === 'number'
				? ` ${t('payload-video-streaming:posterClipChosen', { count: clipLength(clipDuration), time: precise(clipStart) })}`
				: ''
		return `${t('payload-video-streaming:posterHintClip')}${chosen}`
	}
	if (activeMode === 'animated' && caps.animatedPoster === 'preview') {
		return t('payload-video-streaming:posterHintPreview', { provider: providerName })
	}
	return t('payload-video-streaming:posterHintImage')
}

/**
 * @description Whether the active type is picked by scrubbing the video (a frame time, a clip
 * start).
 */
export const scrubs = (activeMode: PosterMode, caps: PosterCaps): boolean =>
	(activeMode === 'frame' && caps.posterFrame === 'time') ||
	(activeMode === 'animated' && caps.animatedPoster === 'clip')

/** @description The provider's animated preview to show, when that is the active type. */
export const animatedPreview = (
	activeMode: PosterMode,
	caps: PosterCaps,
	url: string | undefined,
): string | undefined =>
	activeMode === 'animated' &&
	caps.animatedPoster === 'preview' &&
	typeof url === 'string' &&
	url !== ''
		? url
		: undefined
