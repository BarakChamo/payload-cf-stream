'use client'

import React, { useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'
import { Notice, PvsButton } from './ui.js'
import { UploadProgress } from './UploadProgress.js'
import { useT } from './useT.js'
import { useVideoUpload } from './useVideoUpload.js'
import { WatermarkSelect } from './WatermarkSelect.js'

export interface UploaderProps {
	api: PluginApi
	/** @description Replace the video of this document instead of creating a new one. */
	id?: number | string
	/** @description Heading of the drop zone. Default: "Upload a video" (translated). */
	label?: string
	onComplete: (result: CreateUploadResult) => void
	/**
	 * @description Accept several files at once: called (with the chosen provider) when more than one
	 * file is picked or dropped, e.g. to hand them to `BulkUploader`. A single file still uploads
	 * here.
	 */
	onFiles?: (files: File[], provider?: string, watermark?: null | number | string) => void
	/**
	 * @description Configured providers. With more than one (and no `id`), editors choose where to
	 * upload.
	 */
	providers?: ClientProviderInfo[]
	/** @description Preselected provider id. */
	provider?: string
	/**
	 * @description Preselected watermark (an id, or `null` for none). Default: the plugin's default
	 * watermark.
	 */
	watermark?: null | number | string
	/**
	 * @description Offer a watermark choice (the plugin's `watermarks` option), for providers that
	 * support watermarks.
	 */
	watermarks?: boolean
}

const NO_PROVIDERS: ClientProviderInfo[] = []

/**
 * @description Drag & drop / file picker that uploads straight to the provider with progress,
 * pause/resume and cancel.
 */
export function Uploader({
	id,
	api,
	label,
	onComplete,
	onFiles,
	provider,
	providers = NO_PROVIDERS,
	watermark: initialWatermark,
	watermarks,
}: UploaderProps): React.JSX.Element {
	const t = useT()
	const inputRef = useRef<HTMLInputElement>(null)
	const [dragging, setDragging] = useState(false)
	const [chosen, setChosen] = useState(provider ?? providers[0]?.id)
	const [watermark, setWatermark] = useState(initialWatermark)
	const target =
		providers.find((p) => p.id === (id === undefined ? chosen : provider)) ??
		(id === undefined ? undefined : providers[0])
	const offerWatermark = watermarks === true && typeof target?.capabilities.watermarks === 'string'
	const { cancel, pause, reset, resume, start, state } = useVideoUpload(api)

	const handleFile = async (file: File | undefined) => {
		if (!file) {
			return
		}
		// Providers reject non-video files after upload; warn early but still allow (some containers have no mime type).
		if (
			file.type &&
			!file.type.startsWith('video/') &&
			!file.type.startsWith('audio/') &&
			// oxlint-disable-next-line eslint/no-alert -- a blocking confirmation is the intended UX before uploading a non-video file
			!globalThis.confirm(
				t('payload-video-streaming:uploadNotVideo', { name: file.name, type: file.type }),
			)
		) {
			return
		}
		const result = await start(file, {
			id,
			provider: id === undefined ? chosen : undefined,
			...(offerWatermark ? { watermark } : {}),
		})
		if (result) {
			onComplete(result)
		}
	}

	const handleFiles = (files: FileList | null | undefined) => {
		const list = [...(files ?? [])]
		if (onFiles && list.length > 1) {
			onFiles(list, id === undefined ? chosen : undefined, offerWatermark ? watermark : undefined)
			return
		}
		void handleFile(list[0])
	}

	if (state.phase === 'uploading' || state.phase === 'preparing') {
		return <UploadProgress cancel={cancel} pause={pause} resume={resume} state={state} />
	}

	return (
		<div className="pvs-stack">
			{id === undefined && providers.length > 1 && (
				<label className="pvs-actions">
					<span className="pvs-muted">{t('payload-video-streaming:uploadTo')}</span>
					<select
						className="pvs-input"
						data-testid="video-provider-select"
						onChange={(e) => {
							setChosen(e.target.value)
						}}
						value={chosen}
					>
						{providers.map((p) => (
							<option key={p.id} value={p.id}>
								{p.label}
							</option>
						))}
					</select>
				</label>
			)}
			{offerWatermark && <WatermarkSelect api={api} onChange={setWatermark} value={watermark} />}
			<div
				className={`pvs-dropzone${dragging ? ' pvs-dropzone--active' : ''}`}
				data-testid="video-dropzone"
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
					handleFiles(e.dataTransfer.files)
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
				<strong>{label ?? t('payload-video-streaming:uploadVideoLabel')}</strong>
				<span className="pvs-muted">
					{onFiles
						? t('payload-video-streaming:uploadDropHintMany')
						: t('payload-video-streaming:uploadDropHint')}
				</span>
				<input
					accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.avi,.flv,.mpg,.mpeg,.mxf,.ts,.lxf,.gxf,.3gp,.ogg"
					data-testid="video-file-input"
					hidden
					multiple={Boolean(onFiles)}
					onChange={(e) => {
						handleFiles(e.target.files)
						e.target.value = ''
					}}
					ref={inputRef}
					type="file"
				/>
			</div>
			{state.phase === 'error' && (
				<div className="pvs-row">
					<Notice tone="danger">{state.error}</Notice>
					<PvsButton onClick={reset}>{t('payload-video-streaming:dismiss')}</PvsButton>
				</div>
			)}
		</div>
	)
}
