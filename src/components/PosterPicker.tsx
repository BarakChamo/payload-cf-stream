'use client'

import { useDocumentInfo, useField, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import { posterCapabilities } from '../core/provider.js'
import { CurrentPoster } from './CurrentPoster.js'
import { stringOrUndefined } from './guards.js'
import { PosterChoices } from './PosterChoices.js'
import { PosterScrubber } from './PosterScrubber.js'
import type { PosterMode } from './posterText.js'
import { animatedPreview, clipLength, posterHint, posterModes, scrubs } from './posterText.js'
import { usePluginApi } from './usePluginApi.js'
import { usePosterPlayback } from './usePosterPlayback.js'
import { useT } from './useT.js'

export interface PosterPickerClientProps {
	collectionSlug: string
	defaultProvider?: string
	/** @description Upload collection for poster images, when configured. */
	imageCollection?: string
	providers?: ClientProviderInfo[]
}

/** @description The document, its provider's poster support and the plugin options. */
const usePosterSetup = (
	props: { clientProps?: PosterPickerClientProps } & Partial<PosterPickerClientProps>,
) => {
	const merged = { ...props.clientProps, ...props }
	const { defaultProvider, imageCollection, providers = [] } = merged
	// `id` is null on some Payload versions before the first save.
	const docInfo: { id?: null | number | string } = useDocumentInfo()
	const { api } = usePluginApi(merged.collectionSlug ?? '')
	const providerId =
		useFormFields(([fields]) => stringOrUndefined(fields.provider?.value)) ?? defaultProvider
	const ready = useFormFields(([fields]) => fields.readyToStream?.value === true)
	const savedAt = useFormFields(([fields]) => stringOrUndefined(fields.updatedAt?.value))
	const provider = providers.find((p) => p.id === providerId)
	const caps = provider ? posterCapabilities(provider.capabilities) : null
	return { api, caps, id: docInfo.id, imageCollection, provider, ready, savedAt }
}

/**
 * @description The admin's poster picker: shows the saved poster and sets the poster fields. A
 * frame is picked by scrubbing the video (or, on providers without frame-by-time posters, from
 * their generated thumbnails); an animated clip by its start and length; an image with the upload
 * field below. Changes apply when the document is saved.
 */
export function PosterPicker(
	props: { clientProps?: PosterPickerClientProps } & Partial<PosterPickerClientProps>,
): React.JSX.Element | null {
	const { api, caps, id, imageCollection, provider, ready, savedAt } = usePosterSetup(props)
	const t = useT()

	const mode = useField<null | PosterMode | undefined>({ path: 'poster.mode' })
	const time = useField<null | number>({ path: 'thumbnailTime' })
	const choice = useField<null | number>({ path: 'poster.choice' })
	const clipStart = useField<null | number>({ path: 'poster.clipStart' })
	const clipDuration = useField<null | number>({ path: 'poster.clipDuration' })

	const posterFrame = caps?.posterFrame
	const { choices, error, playback } = usePosterPlayback({
		api,
		choicesWanted: posterFrame === 'choices',
		id,
		ready,
		savedAt,
	})
	const [current, setCurrent] = useState(0)
	const videoRef = useRef<HTMLVideoElement>(null)
	const stopClip = useRef<(() => void) | undefined>(undefined)

	const seek = useCallback((seconds: number) => {
		const video = videoRef.current
		if (video) {
			video.currentTime = seconds
		}
	}, [])

	/** @description Plays the clip in the preview, looping, until another action stops it. */
	const previewClip = useCallback(() => {
		const video = videoRef.current
		if (!video) {
			return
		}
		stopClip.current?.()
		const start = clipStart.value ?? 0
		const end = start + clipLength(clipDuration.value)
		const loop = () => {
			if (video.currentTime >= end || video.currentTime < start - 0.5) {
				video.currentTime = start
			}
		}
		video.currentTime = start
		video.addEventListener('timeupdate', loop)
		void video.play().catch(() => {
			// Autoplay refused: the editor can press play.
		})
		stopClip.current = () => {
			video.removeEventListener('timeupdate', loop)
			video.pause()
		}
	}, [clipDuration.value, clipStart.value])

	useEffect(
		() => () => {
			stopClip.current?.()
		},
		[],
	)

	const modes = caps ? posterModes(t, caps, imageCollection) : []
	if (!caps || modes.length === 0) {
		return null
	}
	if (!ready) {
		return <p className="pvs pvs-muted">{t('payload-video-streaming:posterNotReady')}</p>
	}

	const activeMode: PosterMode = mode.value ?? 'frame'
	const urls = playback?.urls
	const scrubbable = Boolean(urls?.hls) && scrubs(activeMode, caps)
	const hint = posterHint(t, {
		activeMode,
		caps,
		clipDuration: clipDuration.value,
		clipStart: clipStart.value,
		providerName: provider?.label ?? t('payload-video-streaming:thisProvider'),
		time: time.value,
	})
	const animated = animatedPreview(activeMode, caps, urls?.animated)

	return (
		<div className="pvs pvs-container" data-testid="poster-picker">
			<div className="pvs-poster">
				<CurrentPoster error={error} poster={urls?.poster} />

				<div className="pvs-stack">
					<div
						aria-label={t('payload-video-streaming:posterType')}
						className="pvs-tabs"
						role="tablist"
					>
						{modes.map((m) => (
							<button
								aria-selected={activeMode === m.value}
								className="pvs-tab"
								data-testid={`poster-mode-${m.value}`}
								key={m.value}
								onClick={() => {
									stopClip.current?.()
									mode.setValue(m.value)
								}}
								role="tab"
								type="button"
							>
								{m.label}
							</button>
						))}
					</div>
					<span className="pvs-muted">{hint}</span>

					{scrubbable && urls && (
						<PosterScrubber
							activeMode={activeMode}
							clipDuration={clipDuration}
							clipStart={clipStart}
							current={current}
							hls={urls.hls}
							onTime={setCurrent}
							previewClip={previewClip}
							seek={seek}
							thumbnail={urls.thumbnail}
							time={time}
							videoRef={videoRef}
						/>
					)}

					{activeMode === 'frame' && caps.posterFrame === 'choices' && (
						<PosterChoices
							choices={choices}
							onChoose={(n) => {
								choice.setValue(n)
							}}
							selected={choice.value}
						/>
					)}

					{animated !== undefined && (
						<img
							alt={t('payload-video-streaming:posterAnimatedPreview')}
							className="pvs-thumb"
							decoding="async"
							loading="lazy"
							src={animated}
							style={{ maxWidth: '16rem' }}
						/>
					)}
				</div>
			</div>
		</div>
	)
}
