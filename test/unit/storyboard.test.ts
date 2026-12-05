import { describe, expect, it } from 'vitest'

import { posterCapabilities } from '../../src/core/provider.js'
import { validateProvider } from '../../src/core/registry.js'
import {
	buildStoryboardVtt,
	formatVttTime,
	parseStoryboardVtt,
	storyboardCueAt,
	storyboardInterval,
} from '../../src/core/storyboard.js'
import { storedPoster } from '../../src/service.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'

describe('storyboard tracks', () => {
	it('spaces cues 2 s apart for short videos and keeps long ones near 100 cues', () => {
		expect(storyboardInterval(10)).toBe(2)
		expect(storyboardInterval(150)).toBe(2)
		expect(storyboardInterval(600)).toBe(6)
		expect(Math.ceil(3600 / storyboardInterval(3600))).toBeLessThanOrEqual(100)
	})

	it('formats WebVTT times', () => {
		expect(formatVttTime(0)).toBe('00:00:00.000')
		expect(formatVttTime(3725.5)).toBe('01:02:05.500')
	})

	it('writes one cue per interval, each showing the frame from its middle', () => {
		const asked: number[] = []
		const vtt = buildStoryboardVtt(5, (s) => {
			asked.push(s)
			return `https://cdn.example/frame.jpg?time=${s}s`
		})
		expect(asked).toStrictEqual([1, 3, 4.9])
		expect(vtt.startsWith('WEBVTT\n\n')).toBe(true)
		expect(vtt).toContain('00:00:04.000 --> 00:00:05.000\nhttps://cdn.example/frame.jpg?time=4.9s')
		const cues = parseStoryboardVtt(vtt)
		expect(cues.map((c) => [c.start, c.end])).toStrictEqual([
			[0, 2],
			[2, 4],
			[4, 5],
		])
	})

	it('reads sprite tiles, relative URLs and CRLF line endings', () => {
		const text =
			'WEBVTT\r\n\r\n1\r\n00:00.000 --> 00:01.000\r\nsprite.jpg#xywh=0,0,160,90\r\n\r\n00:01.000 --> 00:02.500 align:start\r\nsprite.jpg#xywh=160,0,160,90\r\n'
		const cues = parseStoryboardVtt(text, 'https://image.example/abc/storyboard.vtt?token=t')
		expect(cues).toStrictEqual([
			{
				end: 1,
				start: 0,
				url: 'https://image.example/abc/sprite.jpg',
				xywh: { h: 90, w: 160, x: 0, y: 0 },
			},
			{
				end: 2.5,
				start: 1,
				url: 'https://image.example/abc/sprite.jpg',
				xywh: { h: 90, w: 160, x: 160, y: 0 },
			},
		])
	})

	it('finds the cue for a time', () => {
		const cues = parseStoryboardVtt(buildStoryboardVtt(10, (s) => `f${s}`))
		expect(storyboardCueAt(cues, 0)?.url).toBe('f1')
		expect(storyboardCueAt(cues, 5.5)?.url).toBe('f5')
		expect(storyboardCueAt(cues, 99)?.url).toBe('f9')
		expect(storyboardCueAt([], 1)).toBeNull()
	})
})

describe('posters', () => {
	it('maps the document to the poster providers receive', () => {
		expect(storedPoster({ thumbnailTime: 4 })).toStrictEqual({
			choice: null,
			mode: 'frame',
			time: 4,
		})
		expect(storedPoster({ poster: { choice: 2, mode: 'frame' } })).toStrictEqual({
			choice: 2,
			mode: 'frame',
			time: null,
		})
		expect(storedPoster({ poster: { clipStart: 2, mode: 'animated' } })).toStrictEqual({
			clip: { duration: 3, start: 2 },
			mode: 'animated',
		})
		expect(storedPoster({ poster: { mode: 'animated' }, thumbnailTime: 7 })).toStrictEqual({
			clip: { duration: 3, start: 7 },
			mode: 'animated',
		})
		expect(storedPoster({ poster: { imageUrl: 'https://x/y.jpg', mode: 'image' } })).toStrictEqual({
			imageUrl: 'https://x/y.jpg',
			mode: 'image',
		})
		// An image poster without a resolved image falls back to a frame.
		expect(storedPoster({ poster: { mode: 'image' }, thumbnailTime: 1 })).toMatchObject({
			mode: 'frame',
			time: 1,
		})
	})

	it('defaults poster capabilities from thumbnailTime', () => {
		const base = new StubProvider().capabilities
		expect(posterCapabilities({ ...base, thumbnailTime: true })).toStrictEqual({
			animatedPoster: false,
			posterFrame: 'time',
			storyboard: false,
		})
		expect(posterCapabilities({ ...base, thumbnailTime: false })).toMatchObject({
			posterFrame: false,
		})
	})

	it('requires the methods behind the declared poster capabilities', () => {
		const provider = new StubProvider()
		const choices = Object.assign(typed<StubProvider>(Object.create(provider)), {
			capabilities: { ...provider.capabilities, posterFrame: 'choices' },
		})
		expect(() => {
			validateProvider(choices)
		}).toThrow(/posterChoices/u)
		const generated = Object.assign(typed<StubProvider>(Object.create(provider)), {
			capabilities: { ...provider.capabilities, storyboard: 'generated' },
		})
		expect(() => {
			validateProvider(generated)
		}).toThrow(/frameUrl/u)
	})
})
