/**
 * @description Uploads a file with sequential `PUT` requests carrying `Content-Range` headers (the `put-chunked`
 * protocol, used by providers such as Mux). Works in the browser and in Node; no dependencies.
 *
 * The server answers `308` (or any 2xx) after each chunk; a `Range: bytes=0-N` header on the reply,
 * when present, tells us how much it has really received.
 */
export interface ChunkedUploadOptions {
	/** @description Bytes per request. The last chunk may be smaller. */
	chunkSize: number
	/** @description Custom fetch (tests). */
	fetch?: typeof fetch
	file: Blob
	headers?: Record<string, string>
	onProgress?: (loaded: number, total: number) => void
	url: string
}

export class ChunkedUpload {
	/** @description Bytes the server has acknowledged. */
	public offset = 0
	private controller: AbortController | null = null
	private readonly options: ChunkedUploadOptions

	public constructor(options: ChunkedUploadOptions) {
		if (!(options.chunkSize > 0)) {
			throw new Error('ChunkedUpload: chunkSize must be a positive number of bytes')
		}
		this.options = options
	}

	/**
	 * @description Uploads from the current offset until the file is complete. Rejects with an
	 * AbortError when paused.
	 */
	public async start(): Promise<void> {
		const { chunkSize, file, headers, onProgress, url } = this.options
		const doFetch =
			this.options.fetch ?? (async (...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
		const total = file.size
		const controller = new AbortController()
		this.controller = controller
		while (this.offset < total) {
			const end = Math.min(this.offset + chunkSize, total)
			const res = await doFetch(url, {
				body: file.slice(this.offset, end),
				headers: { ...headers, 'Content-Range': `bytes ${this.offset}-${end - 1}/${total}` },
				method: 'PUT',
				signal: controller.signal,
			})
			if (res.status !== 308 && !res.ok) {
				throw new Error(`Upload failed (HTTP ${res.status})`)
			}
			const range = /bytes=\d+-(?<end>\d+)/u.exec(res.headers.get('range') ?? '')
			this.offset = range ? Number(range[1]) + 1 : end
			onProgress?.(this.offset, total)
		}
		this.controller = null
	}

	/** @description Stops after aborting the request in flight; call `start()` again to resume. */
	public pause(): void {
		this.controller?.abort()
		this.controller = null
	}
}
