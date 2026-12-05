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
export const useStoryboard = (url: null | string | undefined): UseStoryboardResult => {
	const [cues, setCues] = useState<StoryboardCue[]>([])
	useEffect(() => {
		setCues([])
		if (!url) {
			return
		}
		const controller = new AbortController()
		const absolute = new URL(
			url,
			typeof window === 'undefined' ? 'http://localhost' : window.location.href,
		).toString()
		fetch(absolute, { signal: controller.signal })
			.then((res) => (res.ok ? res.text() : ''))
			.then((text) => {
				setCues(parseStoryboardVtt(text, absolute))
			})
			.catch(() => {})
		return () => {
			controller.abort()
		}
	}, [url])
	return { cues, frameAt: (seconds) => storyboardCueAt(cues, seconds) }
}
