'use client'

import React, { useEffect, useRef, useState } from 'react'

import type { VideoTranslationKey } from '../translations/index.js'
import type { PluginApi } from './api.js'
import { formatBytes } from './format.js'
import { Notice, Progress, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'
import { useUploadQueue } from './useUploadQueue.js'
import type { QueuedUpload } from './useUploadQueue.js'

export interface BulkUploaderProps {
	api: PluginApi
	/** @description Uploads running at once. Default 3. */
	concurrency?: number
	/** @description Link target for a finished upload, e.g. its admin edit view. */
	docHref?: (id: number | string) => string
	/** @description Files to start with (e.g. the ones dropped on a single-file uploader). */
	initialFiles?: File[]
	onClose?: () => void
	/** @description Provider id for the new documents. */
	provider?: string
	/**
	 * @description Watermark for the new documents: an id, or `null` for none. Default: the plugin's
	 * default.
	 */
	watermark?: null | number | string
}

const TONE: Record<QueuedUpload['status'], 'error' | 'muted' | 'success' | 'warning'> = {
	cancelled: 'muted',
	done: 'success',
	error: 'error',
	paused: 'muted',
	queued: 'muted',
	uploading: 'warning',
}

const STATUS: Record<QueuedUpload['status'], VideoTranslationKey> = {
	cancelled: 'payload-video-streaming:bulkCancelled',
	done: 'payload-video-streaming:bulkDone',
	error: 'payload-video-streaming:bulkFailed',
	paused: 'payload-video-streaming:paused',
	queued: 'payload-video-streaming:bulkWaiting',
	uploading: 'payload-video-streaming:uploading',
}

/** @description Several files at once: a queue with per-file progress, pause, cancel and retry. */
export function BulkUploader({
	api,
	concurrency,
	docHref,
	initialFiles,
	onClose,
	provider,
	watermark,
}: BulkUploaderProps): React.JSX.Element {
	const queue = useUploadQueue(api, { concurrency, provider, watermark })
	const t = useT()
	const inputRef = useRef<HTMLInputElement>(null)
	const [dragging, setDragging] = useState(false)
	const started = useRef(false)

	useEffect(() => {
		if (!started.current && initialFiles !== undefined && initialFiles.length > 0) {
			started.current = true
			queue.add(initialFiles)
		}
	}, [initialFiles, queue])

	const running = queue.items.filter((i) =>
		['paused', 'queued', 'uploading'].includes(i.status),
	).length
	const done = queue.items.filter((i) => i.status === 'done').length

	return (
		<div className="pvs-stack" data-testid="video-bulk-uploader">
			<div
				className={`pvs-dropzone pvs-dropzone--compact${dragging ? ' pvs-dropzone--active' : ''}`}
				data-testid="video-bulk-dropzone"
				onClick={() => inputRef.current?.click()}
				onDragLeave={() => {
					setDragging(false)
				}}
				onDragOver={(e) => {
					e.preventDefault()
					setDragging(true)
				}}
				onDrop={(e) => {
					e.preventDefault()
					setDragging(false)
					queue.add(e.dataTransfer.files)
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault()
						inputRef.current?.click()
					}
				}}
				// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a drop zone that contains the file input, which a <button> cannot
				role="button"
				tabIndex={0}
			>
				<span className="pvs-muted">{t('payload-video-streaming:bulkDropHint')}</span>
				<input
					accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.avi,.flv,.mpg,.mpeg,.mxf,.ts,.lxf,.gxf,.3gp,.ogg"
					data-testid="video-bulk-file-input"
					hidden
					multiple
					onChange={(e) => {
						if (e.target.files) {
							queue.add(e.target.files)
						}
						e.target.value = ''
					}}
					ref={inputRef}
					type="file"
				/>
			</div>
			<ul className="pvs-list" aria-label={t('payload-video-streaming:bulkList')}>
				{queue.items.map((item) => {
					const pct = item.total ? (item.loaded / item.total) * 100 : 0
					const id = item.result?.id
					const active = item.status === 'uploading' || item.status === 'paused'
					return (
						<li
							className="pvs-list__item"
							data-status={item.status}
							data-testid="video-bulk-item"
							key={item.key}
						>
							<div style={{ minWidth: 0 }}>
								<div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
									{id !== undefined && docHref && item.status === 'done' ? (
										<a href={docHref(id)}>{item.file.name}</a>
									) : (
										item.file.name
									)}
								</div>
								<div className="pvs-muted">{formatBytes(item.file.size)}</div>
							</div>
							<div className="pvs-stack" style={{ gap: 4 }}>
								<span>
									<StatusPill tone={TONE[item.status]}>
										{t(STATUS[item.status])}
										{active ? ` · ${pct.toFixed(0)}%` : ''}
									</StatusPill>
								</span>
								{active && (
									<Progress
										label={t('payload-video-streaming:bulkUploadingFile', { name: item.file.name })}
										value={pct}
									/>
								)}
								{item.error !== undefined && item.error !== '' && (
									<Notice tone="danger">{item.error}</Notice>
								)}
							</div>
							<div className="pvs-actions pvs-actions--end">
								{item.status === 'uploading' &&
									item.result &&
									item.result.upload.protocol !== 'post' && (
										<PvsButton
											onClick={() => {
												queue.pause(item.key)
											}}
										>
											{t('payload-video-streaming:pause')}
										</PvsButton>
									)}
								{item.status === 'paused' && (
									<PvsButton
										onClick={() => {
											queue.resume(item.key)
										}}
									>
										{t('payload-video-streaming:resume')}
									</PvsButton>
								)}
								{['paused', 'queued', 'uploading'].includes(item.status) && (
									<PvsButton
										onClick={() => {
											queue.cancel(item.key)
										}}
									>
										{t('payload-video-streaming:cancel')}
									</PvsButton>
								)}
								{(item.status === 'error' || item.status === 'cancelled') && (
									<PvsButton
										onClick={() => {
											queue.retry(item.key)
										}}
									>
										{t('payload-video-streaming:retry')}
									</PvsButton>
								)}
							</div>
						</li>
					)
				})}
			</ul>
			<div className="pvs-row">
				<span aria-live="polite" className="pvs-muted" data-testid="video-bulk-summary">
					{t('payload-video-streaming:bulkSummary', { count: queue.items.length, done })}
					{running ? ` · ${t('payload-video-streaming:bulkInProgress', { count: running })}` : ''}
				</span>
				<div className="pvs-actions">
					<PvsButton
						onClick={() => {
							queue.clearFinished()
						}}
					>
						{t('payload-video-streaming:bulkClearFinished')}
					</PvsButton>
					{onClose && (
						<PvsButton disabled={running > 0} kind="primary" onClick={onClose}>
							{t('payload-video-streaming:close')}
						</PvsButton>
					)}
				</div>
			</div>
		</div>
	)
}
