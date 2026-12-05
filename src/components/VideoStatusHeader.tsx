'use client'

import React from 'react'

import type { VideoDoc } from '../types.js'
import { statusText } from './format.js'
import { ProcessingError } from './ProcessingError.js'
import { Notice, Progress, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'

const BUSY_STATUSES = new Set(['processing', 'queued', 'waiting'])

/**
 * @description A video document's heading with its status and actions (refresh, replace), and the
 * notices about processing, failures and sync errors.
 */
export function VideoStatusHeader({
	error,
	onReplace,
	onSync,
	pct,
	providerLabel,
	status,
	syncError,
}: {
	error: VideoDoc['error']
	onReplace: () => void
	onSync: () => void
	/** @description Encoding progress in percent, for providers that report it. */
	pct: null | number
	providerLabel: string
	status: null | string
	syncError: null | string
}): React.JSX.Element {
	const t = useT()
	return (
		<>
			<div className="pvs-row">
				<h3 className="pvs-title">
					{t('payload-video-streaming:videoHeading')}
					<StatusPill status={status} testId="video-status">
						{statusText(t, status)}
						{status === 'processing' && pct !== null ? ` ${Math.round(pct)}%` : ''}
					</StatusPill>
				</h3>
				<div className="pvs-actions">
					<PvsButton onClick={onSync} testId="video-sync">
						{t('payload-video-streaming:refreshStatus')}
					</PvsButton>
					<PvsButton onClick={onReplace}>{t('payload-video-streaming:replaceVideo')}</PvsButton>
				</div>
			</div>

			{status === 'processing' && pct !== null && (
				<Progress label={t('payload-video-streaming:encodingProgress')} value={pct} />
			)}
			{status === 'error' && <ProcessingError error={error} providerLabel={providerLabel} />}
			{syncError !== null && syncError !== '' && (
				<Notice tone="danger">
					{t('payload-video-streaming:syncFailed', { error: syncError })}
				</Notice>
			)}
			{status !== null && BUSY_STATUSES.has(status) && (
				<Notice>
					{t('payload-video-streaming:processingNotice', { provider: providerLabel })}
				</Notice>
			)}
		</>
	)
}
