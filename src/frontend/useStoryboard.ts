'use client'

import { useEffect, useState } from 'react'

import { parseStoryboardVtt, storyboardCueAt } from '../core/storyboard.js'
import type { StoryboardCue } from '../core/storyboard.js'

export interface UseStoryboardResult {
	cues: StoryboardCue[]
	/** @description The thumbnail for `seconds`: its image URL and, for sprites, the tile to show. */
	frameAt: (seconds: number) => null | StoryboardCue
}

/**
 * @description Loads a WebVTT thumbnails track (`source.storyboard`) for players without built-in support, e.g.
 * to show a preview while hovering a custom seek bar. Empty until loaded, or when `url` is missing.
 */
const NO_CUES: StoryboardCue[] = []

export const useStoryboard = (url: null | string | undefined): UseStoryboardResult => {
	// Cues belong to the URL they were read from; a new URL starts empty.
	const [loaded, setLoaded] = useState<null | { cues: StoryboardCue[]; url: string }>(null)
	useEffect(() => {
		// Aborting an unused controller is a no-op, so every run returns the same cleanup.
		const controller = new AbortController()
		if (url !== null && url !== undefined && url !== '') {
			const absolute = new URL(
				url,
				typeof window === 'undefined' ? 'http://localhost' : globalThis.location.href,
			).toString()
			fetch(absolute, { signal: controller.signal })
				.then(async (res) => (res.ok ? res.text() : ''))
				.then((text) => {
					setLoaded({ cues: parseStoryboardVtt(text, absolute), url })
				})
				.catch(() => {
					// Aborted, or unreachable: no thumbnails.
				})
		}
		return () => {
			controller.abort()
		}
	}, [url])
	const cues = loaded !== null && loaded.url === url ? loaded.cues : NO_CUES
	return { cues, frameAt: (seconds) => storyboardCueAt(cues, seconds) }
}
