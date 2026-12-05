/**
 * @description Seek-preview thumbnails ("storyboards") as WebVTT thumbnail tracks: each cue is a
 * time range and the image to show for it, optionally a tile of a sprite (`#xywh=x,y,w,h`).
 * Vidstack, Plyr, Video.js (with a thumbnails plugin), Media Chrome and Mux Player read this
 * format.
 *
 * Pure functions with no Node, Payload or React imports: the server writes tracks with them and
 * browsers read them.
 */

export type StoryboardCue = {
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

/**
 * @description Reads a WebVTT thumbnails track. Relative image URLs are resolved against `baseUrl` (the track's
 * own URL), as players do.
 */
export const parseStoryboardVtt = (text: string, baseUrl?: string): StoryboardCue[] => {
	const cues: StoryboardCue[] = []
	const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/)
	for (const block of blocks) {
		const lines = block.split('\n').filter(Boolean)
		const timing = lines.findIndex((line) => line.includes('-->'))
		const target = timing >= 0 ? lines[timing + 1]?.trim() : undefined
		if (timing < 0 || !target) {
			continue
		}
		const [from, to] = lines[timing]!.split('-->')
		const [href, fragment] = target.split('#')
		const url = baseUrl ? new URL(href!, baseUrl).toString() : href!
		const match = fragment ? /^xywh=(\d+),(\d+),(\d+),(\d+)$/.exec(fragment) : null
		cues.push({
			end: parseVttTime(to!.trim().split(/\s/)[0]!),
			start: parseVttTime(from!),
			url,
			...(match
				? {
						xywh: {
							h: Number(match[4]),
							w: Number(match[3]),
							x: Number(match[1]),
							y: Number(match[2]),
						},
					}
				: {}),
		})
	}
	return cues
}

/** @description The cue showing at `seconds`, or null. */
export const storyboardCueAt = (cues: StoryboardCue[], seconds: number): null | StoryboardCue => {
	let low = 0
	let high = cues.length - 1
	while (low <= high) {
		const mid = (low + high) >> 1
		const cue = cues[mid]!
		if (seconds < cue.start) {
			high = mid - 1
		} else if (seconds >= cue.end) {
			low = mid + 1
		} else {
			return cue
		}
	}
	return cues.length && seconds >= cues[cues.length - 1]!.end ? cues[cues.length - 1]! : null
}
