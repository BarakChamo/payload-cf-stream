import { nonEmpty } from '../guards.js'
import { ignoreError, networkErrorDetail, sleep } from '../http.js'
import { MuxClientBase } from './clientBase.js'
import { MuxError } from './errors.js'
import type { MuxCreateUploadRequest, MuxUpload } from './types.js'

const enc = encodeURIComponent

/** @description Direct uploads of the Mux REST client. */
export class MuxUploadClient extends MuxClientBase {
	// ---------------------------------------------------------------------------
	// Direct uploads
	// ---------------------------------------------------------------------------

	public async createUpload(body: MuxCreateUploadRequest): Promise<MuxUpload> {
		return this.request<MuxUpload>('/video/v1/uploads', { json: body, method: 'POST' })
	}

	public async getUpload(uploadId: string): Promise<MuxUpload> {
		return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}`)
	}

	public async cancelUpload(uploadId: string): Promise<MuxUpload> {
		return this.request<MuxUpload>(`/video/v1/uploads/${enc(uploadId)}/cancel`, { method: 'PUT' })
	}

	/**
	 * @description Sends a file to a direct-upload URL: one `PUT` when it fits in `chunkSize`,
	 * otherwise resumable `PUT`s with `Content-Range` headers (308 = continue). No Mux credentials
	 * are sent: the URL is signed. Each request is retried on network errors, 429 and 5xx
	 * (`maxRetries`, backoff from `retryBaseDelayMs`); a final failure is a `MuxError` naming the
	 * bytes that could not be sent.
	 */
	public async putFile(url: string, file: Blob, chunkSize = 0): Promise<void> {
		const total = file.size
		if (!chunkSize || total <= chunkSize) {
			await this.putChunk(url, file, undefined, `the file (${total} bytes)`)
			return
		}
		let offset = 0
		while (offset < total) {
			const end = Math.min(offset + chunkSize, total)
			const res = await this.putChunk(
				url,
				file.slice(offset, end),
				`bytes ${offset}-${end - 1}/${total}`,
				`bytes ${offset}-${end - 1} of ${total}`,
			)
			const last = /bytes=\d+-(?<last>\d+)/u.exec(res.headers.get('range') ?? '')?.groups?.last
			offset = last === undefined ? end : Number(last) + 1
		}
	}

	/**
	 * @description One `PUT` to a direct-upload URL. Network errors, 429 and 5xx are retried with exponential
	 * backoff: the URL is resumable, so sending the same byte range again is safe (bytes the server
	 * already has are ignored). Resolves on 2xx and 308 (resume incomplete).
	 */
	private async putChunk(
		url: string,
		body: Blob,
		contentRange: string | undefined,
		what: string,
	): Promise<Response> {
		const range = nonEmpty(contentRange)
		const init: RequestInit = {
			body,
			headers: range === undefined ? {} : { 'Content-Range': range },
			method: 'PUT',
		}
		let attempt = 0
		for (;;) {
			const res = await this.tryPut(url, init, what, attempt)
			if (res === null) {
				attempt += 1
				await sleep(this.backoff(attempt))
			} else {
				await res.body?.cancel().catch(ignoreError)
				if (res.ok || res.status === 308) {
					return res
				}
				const retryable = res.status === 429 || res.status >= 500
				if (!retryable || attempt >= this.maxRetries) {
					const tries = attempt ? ` after ${attempt + 1} attempts` : ''
					throw new MuxError(
						`Mux upload failed (HTTP ${res.status}) sending ${what}${tries}`,
						res.status,
					)
				}
				attempt += 1
				await sleep(this.backoff(attempt, res))
			}
		}
	}

	/** @description One `PUT`; `null` when it failed on the network and may be retried. */
	private async tryPut(
		url: string,
		init: RequestInit,
		what: string,
		attempt: number,
	): Promise<null | Response> {
		try {
			return await this.fetchImpl(url, init)
		} catch (error) {
			if (attempt < this.maxRetries) {
				return null
			}
			throw new MuxError(
				`Mux upload failed: could not send ${what} after ${attempt + 1} attempts (${networkErrorDetail(error)})`,
				0,
			)
		}
	}
}
