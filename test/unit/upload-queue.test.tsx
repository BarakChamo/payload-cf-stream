// @vitest-environment happy-dom
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PluginApi } from '../../src/components/api.js'
import type { CreateUploadResult } from '../../src/types.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Started {
	callbacks: {
		onCreated?: (r: CreateUploadResult) => void
		onProgress?: (l: number, t: number) => void
	}
	cancel: ReturnType<typeof vi.fn>
	fail: (message: string) => void
	file: File
	finish: () => void
	options: { provider?: string }
	pause: ReturnType<typeof vi.fn>
	resume: ReturnType<typeof vi.fn>
}

const started: Started[] = []
let nextId = 1

vi.mock('../../src/components/uploadFile.js', () => ({
	uploadVideoFile: (
		_api: unknown,
		file: File,
		options: Started['options'],
		callbacks: Started['callbacks'],
	) => {
		let resolve!: (r: CreateUploadResult) => void
		let reject!: (e: Error) => void
		const done = new Promise<CreateUploadResult>((res, rej) => {
			resolve = res
			reject = rej
		})
		const result: CreateUploadResult = {
			id: nextId++,
			provider: 'fake',
			upload: { protocol: 'tus', ref: {} },
		}
		const entry: Started = {
			callbacks,
			cancel: vi.fn(() => {
				reject(new Error('Upload cancelled'))
			}),
			fail: (message) => {
				reject(new Error(message))
			},
			file,
			finish: () => {
				callbacks.onProgress?.(file.size, file.size)
				resolve(result)
			},
			options,
			pause: vi.fn(),
			resume: vi.fn(),
		}
		started.push(entry)
		queueMicrotask(() => callbacks.onCreated?.(result))
		return { cancel: entry.cancel, canPause: true, done, pause: entry.pause, resume: entry.resume }
	},
}))

const { useUploadQueue } = await import('../../src/components/useUploadQueue.js')

type Queue = ReturnType<typeof useUploadQueue>
const files = (n: number) =>
	Array.from(
		{ length: n },
		(_, i) => new File(['x'.repeat(i + 1)], `clip-${i + 1}.mp4`, { type: 'video/mp4' }),
	)
const flush = async () => act(async () => new Promise((r) => setTimeout(r, 0)))

let root: ReturnType<typeof createRoot>
let queue!: Queue
const uploaded: string[] = []

const mount = async (options: Parameters<typeof useUploadQueue>[1] = {}, strict = false) => {
	const Probe = () => {
		queue = useUploadQueue({} as PluginApi, {
			...options,
			onUploaded: (_r, f) => uploaded.push(f.name),
		})
		return null
	}
	root = createRoot(document.createElement('div'))
	await act(async () => {
		root.render(
			strict ? (
				<StrictMode>
					<Probe />
				</StrictMode>
			) : (
				<Probe />
			),
		)
	})
}

const statuses = () => queue.items.map((i) => i.status)

beforeEach(() => {
	started.length = 0
	uploaded.length = 0
})
afterEach(async () => {
	await act(async () => {
		root.unmount()
	})
})

describe('useUploadQueue', () => {
	it('runs at most `concurrency` uploads and starts the next as each finishes, in order', async () => {
		await mount({ concurrency: 2, provider: 'mux' })
		await act(async () => {
			queue.add(files(5))
		})
		await flush()
		expect(started.map((s) => s.file.name)).toEqual(['clip-1.mp4', 'clip-2.mp4'])
		expect(started[0]!.options.provider).toBe('mux')
		expect(statuses()).toEqual(['uploading', 'uploading', 'queued', 'queued', 'queued'])

		await act(async () => {
			started[1]!.finish()
		})
		await flush()
		expect(started.map((s) => s.file.name)).toEqual(['clip-1.mp4', 'clip-2.mp4', 'clip-3.mp4'])
		expect(statuses()).toEqual(['uploading', 'done', 'uploading', 'queued', 'queued'])
		expect(queue.items[1]).toMatchObject({ loaded: 2, result: { id: 2 } })
		expect(uploaded).toEqual(['clip-2.mp4'])

		// Finish whatever is running until the queue drains.
		const running = () =>
			started.find((s) => queue.items.find((item) => item.file === s.file)?.status === 'uploading')
		for (let next = running(); next; next = running()) {
			await act(async () => {
				next.finish()
			})
			await flush()
		}
		expect(statuses()).toEqual(['done', 'done', 'done', 'done', 'done'])
		expect(started).toHaveLength(5)
	})

	it('keeps a paused upload in its slot and resumes it', async () => {
		await mount({ concurrency: 1 })
		await act(async () => {
			queue.add(files(2))
		})
		await flush()
		const key = queue.items[0]!.key
		await act(async () => {
			queue.pause(key)
		})
		await flush()
		expect(started[0]!.pause).toHaveBeenCalled()
		expect(statuses()).toEqual(['paused', 'queued'])
		expect(started).toHaveLength(1)
		await act(async () => {
			queue.resume(key)
		})
		expect(started[0]!.resume).toHaveBeenCalled()
		expect(statuses()[0]).toBe('uploading')
	})

	it('cancels running and queued uploads, and retries them as new uploads', async () => {
		await mount({ concurrency: 1 })
		await act(async () => {
			queue.add(files(2))
		})
		await flush()
		await act(async () => {
			queue.cancel(queue.items[1]!.key)
		}) // Still queued: never starts
		await act(async () => {
			queue.cancel(queue.items[0]!.key)
		})
		await flush()
		expect(started[0]!.cancel).toHaveBeenCalled()
		expect(statuses()).toEqual(['cancelled', 'cancelled'])
		expect(started).toHaveLength(1)

		await act(async () => {
			queue.retry(queue.items[0]!.key)
		})
		await flush()
		expect(started).toHaveLength(2)
		expect(statuses()).toEqual(['uploading', 'cancelled'])
	})

	it('reports failures per file and keeps going', async () => {
		await mount({ concurrency: 1 })
		await act(async () => {
			queue.add(files(2))
		})
		await flush()
		await act(async () => {
			started[0]!.fail('Upload failed (HTTP 413)')
		})
		await flush()
		expect(queue.items[0]).toMatchObject({ error: 'Upload failed (HTTP 413)', status: 'error' })
		expect(statuses()[1]).toBe('uploading')
	})

	it('clears finished items only', async () => {
		await mount({ concurrency: 1 })
		await act(async () => {
			queue.add(files(2))
		})
		await flush()
		await act(async () => {
			started[0]!.finish()
		})
		await flush()
		await act(async () => {
			queue.clearFinished()
		})
		expect(queue.items.map((i) => i.file.name)).toEqual(['clip-2.mp4'])
	})

	it('works under StrictMode: each file uploads exactly once', async () => {
		await mount({ concurrency: 3 }, true)
		await act(async () => {
			queue.add(files(4))
		})
		await flush()
		expect(started.map((s) => s.file.name)).toEqual(['clip-1.mp4', 'clip-2.mp4', 'clip-3.mp4'])
		await act(async () => {
			started[0]!.finish()
		})
		await flush()
		expect(started.map((s) => s.file.name)).toEqual([
			'clip-1.mp4',
			'clip-2.mp4',
			'clip-3.mp4',
			'clip-4.mp4',
		])
	})

	it('cancels running uploads when the component unmounts', async () => {
		await mount({ concurrency: 2 })
		await act(async () => {
			queue.add(files(2))
		})
		await flush()
		await act(async () => {
			root.unmount()
		})
		expect(started.every((s) => s.cancel.mock.calls.length === 1)).toBe(true)
		root = createRoot(document.createElement('div')) // For afterEach
	})
})
