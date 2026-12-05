/** @description Fixtures of the migrateFromCfStream suites: a legacy payload-cf-stream document. */

export const LEGACY = 'cf-stream-videos'

export const legacyDoc = (n: number, extra: Record<string, unknown> = {}) => ({
	allowedOrigins: ['example.com'],
	captions: [{ generated: true, label: 'English', language: 'en', status: 'inprogress' }],
	cloudflare: { status: { state: 'ready' }, uid: `uid${n}` },
	creator: 'user-1',
	downloads: { audio: null, mp4: 'ready', mp4Percent: 100 },
	duration: 10,
	encodingProgress: 100,
	error: { code: null, message: null },
	height: 720,
	meta: { campaign: 'launch' },
	readyToStream: true,
	replacedStreamUID: null,
	requireSignedURLs: n % 2 === 0,
	size: 1234,
	status: 'ready',
	streamUID: `uid${n}`,
	thumbnailTimestampPct: 0.25,
	title: `Legacy ${n}`,
	width: 1280,
	...extra,
})
