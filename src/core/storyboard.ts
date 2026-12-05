/**
 * @description Seek-preview thumbnails ("storyboards") as WebVTT thumbnail tracks: each cue is a
 * time range and the image to show for it, optionally a tile of a sprite (`#xywh=x,y,w,h`).
 * Vidstack, Plyr, Video.js (with a thumbnails plugin), Media Chrome and Mux Player read this
 * format.
 *
 * Pure functions with no Node, Payload or React imports: the server writes tracks with them and
 * browsers read them.
 */

export interface StoryboardCue {
	/** @description Seconds. */
	end: number
	/** @description Seconds. */
	start: number
	/** @description The image URL, without the `#xywh` fragment. */
	url: string
	/** @description The tile within a sprite, when the cue points at one. */
	xywh?: { h: number; w: number; x: number; y: number }
}

/**
 * @description Seconds between generated thumbnails: 2 s for short videos, at most ~100 cues for
 * long ones.
 */
export const storyboardInterval = (duration: number): number =>
	Math.max(2, Math.ceil(duration / 100))

const pad = (n: number, size = 2) => String(n).padStart(size, '0')

/** @description `hh:mm:ss.mmm` */
export const formatVttTime = (seconds: number): string => {
	const ms = Math.max(0, Math.round(seconds * 1000))
	const h = Math.floor(ms / 3_600_000)
	const m = Math.floor((ms % 3_600_000) / 60_000)
	const s = Math.floor((ms % 60_000) / 1000)
	return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`
}

/**
 * @description A WebVTT thumbnails track for a video of `duration` seconds: one cue per interval,
 * each showing the frame from the middle of its range (`frameAt(seconds)` returns that frame's
 * URL).
 */
export const buildStoryboardVtt = (
	duration: number,
	frameAt: (seconds: number) => string,
	interval = storyboardInterval(duration),
): string => {
	const lines = ['WEBVTT', '']
	for (let start = 0; start < duration; start += interval) {
		const end = Math.min(start + interval, duration)
		const middle = Math.min(start + interval / 2, Math.max(0, duration - 0.1))
		lines.push(`${formatVttTime(start)} --> ${formatVttTime(end)}`, frameAt(middle), '')
	}
	return lines.join('\n')
}

const parseVttTime = (value: string): number => {
	const parts = value.trim().split(':').map(Number)
	return parts.reduce((total, part) => total * 60 + part, 0)
}

const XYWH = /^xywh=(?<x>\d+),(?<y>\d+),(?<w>\d+),(?<h>\d+)$/u

/** @description The sprite tile of a `#xywh=x,y,w,h` fragment, if it is one. */
const parseXywh = (fragment: string | undefined): StoryboardCue['xywh'] => {
	if (fragment === undefined || fragment === '') {
		return undefined
	}
	const groups = XYWH.exec(fragment)?.groups
	if (groups === undefined) {
		return undefined
	}
	return { h: Number(groups.h), w: Number(groups.w), x: Number(groups.x), y: Number(groups.y) }
}

/** @description One cue block of a thumbnails track, or `undefined` when it isn't a cue. */
const parseCue = (block: string, baseUrl: string | undefined): StoryboardCue | undefined => {
	const lines = block.split('\n').filter(Boolean)
	const timing = lines.findIndex((line) => line.includes('-->'))
	const timingLine = lines[timing]
	const target = timing === -1 ? undefined : lines[timing + 1]?.trim()
	if (timingLine === undefined || target === undefined || target === '') {
		return undefined
	}
	// The timing line contains `-->` and split() returns at least one part, so the defaults are unused.
	const [from = '', to = ''] = timingLine.split('-->')
	const [href = '', fragment] = target.split('#')
	const [end = ''] = to.trim().split(/\s/u)
	const url = baseUrl !== undefined && baseUrl !== '' ? new URL(href, baseUrl).toString() : href
	const xywh = parseXywh(fragment)
	return {
		end: parseVttTime(end),
		start: parseVttTime(from),
		url,
		...(xywh === undefined ? {} : { xywh }),
	}
}

/**
 * @description Reads a WebVTT thumbnails track. Relative image URLs are resolved against `baseUrl` (the track's
 * own URL), as players do.
 */
export const parseStoryboardVtt = (text: string, baseUrl?: string): StoryboardCue[] => {
	const cues: StoryboardCue[] = []
	for (const block of text.replaceAll(/\r\n?/gu, '\n').split(/\n{2,}/u)) {
		const cue = parseCue(block, baseUrl)
		if (cue !== undefined) {
			cues.push(cue)
		}
	}
	return cues
}

/** @description The cue showing at `seconds`, or null. */
export const storyboardCueAt = (cues: StoryboardCue[], seconds: number): null | StoryboardCue => {
	let low = 0
	let high = cues.length - 1
	while (low <= high) {
		const mid = Math.floor((low + high) / 2)
		const cue = cues[mid]
		if (cue === undefined) {
			break
		}
		if (seconds < cue.start) {
			high = mid - 1
		} else if (seconds >= cue.end) {
			low = mid + 1
		} else {
			return cue
		}
	}
	const last = cues.at(-1)
	return last !== undefined && seconds >= last.end ? last : null
}
