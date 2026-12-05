'use client'

import type React from 'react'

import { isSet } from './playerOptions.js'
import type { VideoUploaderControls, VideoUploaderState } from './VideoUploader.js'

/** @description `VideoUploader`'s built-in status line, when no `children` render their own. */
export function DefaultStatus({
	controls,
	state,
}: {
	controls: VideoUploaderControls
	state: VideoUploaderState
}): React.JSX.Element | null {
	if (state.phase === 'error') {
		return (
			<p className="pvs-uploader-error" role="alert">
				{state.error}
			</p>
		)
	}
	if (state.phase === 'processing') {
		const progress = state.doc?.progress
		return (
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- public markup users style (p.pvs-uploader-status); <output> would change it
			<p className="pvs-uploader-status" role="status">
				Uploaded. Processing{isSet(progress) ? ` (${Math.round(progress)}%)` : ''}…
			</p>
		)
	}
	if (state.phase === 'ready') {
		return (
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- public markup users style (div.pvs-uploader-status); <output> would change it
			<div className="pvs-uploader-status" role="status">
				<p>Your video is ready.</p>
				<button
					onClick={() => {
						controls.reset()
					}}
					type="button"
				>
					Upload another
				</button>
			</div>
		)
	}
	if (state.phase === 'uploading') {
		const pct = state.total ? Math.round((state.loaded / state.total) * 100) : 0
		return (
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- public markup users style (div.pvs-uploader-status); <output> would change it
			<div className="pvs-uploader-status" role="status">
				<progress max={100} value={pct} />
				<span>
					{state.paused ? 'Paused' : 'Uploading'} {pct}%
				</span>
				{state.canPause && (
					<button
						onClick={() => {
							if (state.paused) {
								controls.resume()
							} else {
								controls.pause()
							}
						}}
						type="button"
					>
						{state.paused ? 'Resume' : 'Pause'}
					</button>
				)}
				<button
					onClick={() => {
						controls.cancel()
					}}
					type="button"
				>
					Cancel
				</button>
			</div>
		)
	}
	return null
}
