'use client'

import React from 'react'

import type { PosterMode } from './posterText.js'
import { precise } from './posterText.js'
import { ScrubVideo } from './ScrubVideo.js'
import { PvsButton } from './ui.js'
import { useT } from './useT.js'

/** @description A number field of the poster group, as `useField` returns it. */
interface NumberField {
	setValue: (value: number) => void
	value: null | number | undefined
}

/** @description Scrubbing the video to pick a poster frame, or the start of an animated clip. */
export function PosterScrubber({
	activeMode,
	clipDuration,
	clipStart,
	current,
	hls,
	onTime,
	previewClip,
	seek,
	thumbnail,
	time,
	videoRef,
}: {
	activeMode: PosterMode
	clipDuration: NumberField
	clipStart: NumberField
	current: number
	hls: string
	onTime: (seconds: number) => void
	previewClip: () => void
	seek: (seconds: number) => void
	thumbnail: string | undefined
	time: NumberField
	videoRef: React.Ref<HTMLVideoElement>
}): React.JSX.Element {
	const t = useT()
	const chosenTime = time.value
	return (
		<div className="pvs-scrubber">
			<ScrubVideo onTime={onTime} poster={thumbnail} ref={videoRef} src={hls} />
			<div className="pvs-actions">
				{[-1, -0.1, 0.1, 1].map((step) => (
					<PvsButton
						aria-label={t(
							step > 0
								? 'payload-video-streaming:posterSeekForward'
								: 'payload-video-streaming:posterSeekBack',
							{ count: Math.abs(step) },
						)}
						key={step}
						onClick={() => {
							seek(Math.max(0, current + step))
						}}
					>
						{step > 0 ? '+' : '−'}
						{t('payload-video-streaming:secondsShort', { count: Math.abs(step) })}
					</PvsButton>
				))}
				<span className="pvs-time" data-testid="poster-current-time">
					{precise(current)}
				</span>
			</div>
			<div className="pvs-actions">
				{activeMode === 'frame' ? (
					<>
						<PvsButton
							kind="primary"
							onClick={() => {
								time.setValue(Math.round(current * 10) / 10)
							}}
							testId="poster-use-frame"
						>
							{t('payload-video-streaming:posterUseFrame')}
						</PvsButton>
						{typeof chosenTime === 'number' && (
							<PvsButton
								onClick={() => {
									seek(chosenTime)
								}}
							>
								{t('payload-video-streaming:posterShowFrame')}
							</PvsButton>
						)}
					</>
				) : (
					<>
						<PvsButton
							kind="primary"
							onClick={() => {
								clipStart.setValue(Math.round(current * 10) / 10)
								const length = clipDuration.value
								if (
									length === null ||
									length === undefined ||
									length === 0 ||
									Number.isNaN(length)
								) {
									clipDuration.setValue(3)
								}
							}}
							testId="poster-clip-start"
						>
							{t('payload-video-streaming:posterStartClip')}
						</PvsButton>
						<PvsButton onClick={previewClip} testId="poster-clip-preview">
							{t('payload-video-streaming:posterPreviewClip')}
						</PvsButton>
					</>
				)}
			</div>
		</div>
	)
}
