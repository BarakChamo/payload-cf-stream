import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { PluginApi } from '../../src/components/api.js'
import { useVideoUpload } from '../../src/components/useVideoUpload.js'
import type { CreateUploadResult } from '../../src/types.js'
// @vitest-environment happy-dom
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'

const uploads = vi.hoisted((): Record<string, unknown>[] => [])
vi.mock('tus-js-client', () => ({
	Upload: class {
		public readonly abort = vi.fn<() => void>()
		private readonly options: Record<string, unknown> & { onSuccess: () => void }
		public constructor(
			_file: unknown,
			options: Record<string, unknown> & { onSuccess: () => void },
		) {
			this.options = options
			uploads.push(options)
		}
		public start() {
			this.options.onSuccess()
		}
	},
}))

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

const run = async (upload: CreateUploadResult['upload']) => {
	const api = typed<PluginApi>({
		createUpload: async () => ({ id: 1, provider: 'bunny', upload }),
	})
	let hook!: ReturnType<typeof useVideoUpload>
	function Probe() {
		hook = useVideoUpload(api)
		return null
	}
	const root = createRoot(document.createElement('div'))
	await act(async () => {
		root.render(<Probe />)
	})
	await act(async () => {
		await hook.start(new File(['abc'], 'clip.mp4', { type: 'video/mp4' }))
	})
	await act(async () => {
		root.unmount()
	})
	return defined(uploads.at(-1), 'tus upload options')
}

describe('useVideoUpload (tus)', () => {
	it('passes endpoint, headers and metadata, and leaves chunkSize out when the provider sets none', async () => {
		const options = await run({
			endpoint: 'https://video.bunnycdn.com/tusupload',
			headers: { VideoId: 'g' },
			metadata: { title: 'Clip' },
			protocol: 'tus',
			ref: { assetId: 'g' },
		})
		expect(options).toMatchObject({
			endpoint: 'https://video.bunnycdn.com/tusupload',
			headers: { VideoId: 'g' },
			metadata: { filename: 'clip.mp4', filetype: 'video/mp4', title: 'Clip' },
			uploadSize: 3,
		})
		// Tus-js-client turns an explicit `chunkSize: undefined` into NaN, which sends empty requests.
		expect('chunkSize' in options).toBe(false)
	})

	it('passes a chunk size when the provider sets one', async () => {
		const options = await run({
			chunkSize: 5_242_880,
			protocol: 'tus',
			ref: { assetId: 'u' },
			uploadUrl: 'https://upload.example/tus/u',
		})
		expect(options).toMatchObject({
			chunkSize: 5_242_880,
			uploadUrl: 'https://upload.example/tus/u',
		})
	})
})
