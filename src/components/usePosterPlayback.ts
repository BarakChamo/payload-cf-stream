'use client'

import { useEffect, useState } from 'react'

import type { VideoPlayback } from '../types.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'

/**
 * @description The playback (with the saved poster) and, for `posterFrame: 'choices'`, the generated
 * thumbnails of a ready video; read again after each save (`savedAt`).
 */
export const usePosterPlayback = ({
	api,
	choicesWanted,
	id,
	ready,
	savedAt,
}: {
	api: PluginApi
	choicesWanted: boolean
	id: null | number | string | undefined
	ready: boolean
	savedAt: string | undefined
}): { choices: string[]; error: null | string; playback: null | VideoPlayback } => {
	const [playback, setPlayback] = useState<null | VideoPlayback>(null)
	const [choices, setChoices] = useState<string[]>([])
	// The error of the read for this document and save; a newer read hides an older error.
	const readKey = `${String(id)}|${savedAt ?? ''}`
	const [error, setError] = useState<null | { key: string; message: string }>(null)

	useEffect(() => {
		let cancelled = false
		if (id !== undefined && id !== null && ready) {
			api
				.playback(id)
				.then((p) => {
					if (!cancelled) {
						setPlayback(p)
					}
				})
				.catch((error_: unknown) => {
					if (!cancelled) {
						setError({ key: readKey, message: errorMessage(error_) })
					}
				})
			if (choicesWanted) {
				api
					.posterChoices(id)
					.then(({ choices: list }) => {
						if (!cancelled) {
							setChoices(list)
						}
					})
					.catch(() => {
						// Without choices the picker shows none.
					})
			}
		}
		return () => {
			cancelled = true
		}
	}, [api, choicesWanted, id, ready, readKey])

	return { choices, error: error?.key === readKey ? error.message : null, playback }
}
