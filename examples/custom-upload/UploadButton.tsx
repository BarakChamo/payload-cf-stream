'use client'

import { createPluginApi, useVideoUpload } from 'payload-video-streaming/client'
/**
 * @description A video upload button for your own (non-admin) frontend, e.g. a creator dashboard. Bytes go
 * straight from the browser to the video provider; large files upload resumably with pause/resume.
 * The signed-in user needs `create` access on the videos collection (and `access.upload`, if set).
 */
import { useMemo } from 'react'

export function UploadButton({ onUploaded }: { onUploaded?: (id: number | string) => void }) {
	const api = useMemo(() => createPluginApi('/api', 'videos'), [])
	const { cancel, pause, reset, resume, start, state } = useVideoUpload(api)

	const upload = async (file: File) => {
		const result = await start(file, { title: file.name.replace(/\.[^.]+$/u, '') })
		if (result) {
			onUploaded?.(result.id)
		}
	}

	if (state.phase === 'uploading') {
		const pct = state.total ? Math.round((state.loaded / state.total) * 100) : 0
		return (
			<div>
				<progress max={100} value={pct} /> {pct}%
				{state.result.upload.protocol !== 'post' &&
					(state.paused ? (
						<button onClick={resume} type="button">
							Resume
						</button>
					) : (
						<button onClick={pause} type="button">
							Pause
						</button>
					))}
				<button onClick={cancel} type="button">
					Cancel
				</button>
			</div>
		)
	}
	if (state.phase === 'done') {
		return (
			<p>
				Uploaded! Your video is processing.{' '}
				<button onClick={reset} type="button">
					Upload another
				</button>
			</p>
		)
	}
	return (
		<label>
			{state.phase === 'preparing' ? 'Preparing…' : 'Upload a video'}
			<input
				accept="video/*"
				disabled={state.phase === 'preparing'}
				onChange={(e) => {
					const file = e.target.files?.[0]
					if (file) {
						void upload(file)
					}
				}}
				type="file"
			/>
			{state.phase === 'error' && <span role="alert">{state.error}</span>}
		</label>
	)
}
