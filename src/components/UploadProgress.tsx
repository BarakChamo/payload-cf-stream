'use client'

import React from 'react'

import { formatBytes } from './format.js'
import { Progress, PvsButton } from './ui.js'
import { useT } from './useT.js'
import type { UploadState } from './useVideoUpload.js'

/** @description An upload being prepared or sent: progress, and pause / resume / cancel. */
export function UploadProgress({
	cancel,
	pause,
	resume,
	state,
}: {
	cancel: () => void
	pause: () => void
	resume: () => void
	state: Extract<UploadState, { phase: 'preparing' } | { phase: 'uploading' }>
}): React.JSX.Element {
	const t = useT()
	const pct = state.phase === 'uploading' && state.total ? (state.loaded / state.total) * 100 : 0
	return (
		<div className="pvs-stack" data-testid="video-upload-progress">
			<div className="pvs-row">
				<span aria-live="polite">
					{state.phase === 'preparing'
						? t('payload-video-streaming:uploadPreparing')
						: t(
								state.paused
									? 'payload-video-streaming:uploadPaused'
									: 'payload-video-streaming:uploadUploading',
								{
									loaded: state.loaded > 0 ? formatBytes(state.loaded) : '0 B',
									percent: pct.toFixed(0),
									total: formatBytes(state.total),
								},
							)}
				</span>
				{state.phase === 'uploading' && (
					<div className="pvs-actions">
						{state.result.upload.protocol !== 'post' &&
							(state.paused ? (
								<PvsButton onClick={resume}>{t('payload-video-streaming:resume')}</PvsButton>
							) : (
								<PvsButton onClick={pause}>{t('payload-video-streaming:pause')}</PvsButton>
							))}
						<PvsButton onClick={cancel}>{t('payload-video-streaming:cancel')}</PvsButton>
					</div>
				)}
			</div>
			<Progress label={t('payload-video-streaming:uploadProgress')} value={pct} />
		</div>
	)
}
