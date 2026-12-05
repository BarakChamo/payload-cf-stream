/**
 * @description Helpers for the tus resumable-upload protocol as used by Cloudflare Stream.
 *
 * @see https://developers.cloudflare.com/stream/uploading-videos/resumable-uploads/
 */

/** @description Cloudflare requires chunks to be a multiple of 256 KiB. */
export const TUS_CHUNK_MULTIPLE = 256 * 1024
/** @description Minimum chunk size (except for the final chunk / files smaller than this). */
export const TUS_MIN_CHUNK_SIZE = 5 * 1024 * 1024
/** @description Maximum chunk size accepted by Cloudflare. */
export const TUS_MAX_CHUNK_SIZE = 200 * 1024 * 1024
/** @description Cloudflare's recommended chunk size. */
export const TUS_DEFAULT_CHUNK_SIZE = 50 * 1024 * 1024

const toBase64 = (value: string): string => Buffer.from(value, 'utf8').toString('base64')

/**
 * @description Encodes a tus `Upload-Metadata` header. Keys with `true` become value-less flags
 * (e.g. `requiresignedurls`), `false`/`undefined`/`null` keys are omitted, other values are
 * base64-encoded.
 */
export const encodeTusMetadata = (
	metadata: Record<string, boolean | null | number | string | undefined>,
): string => {
	const parts: string[] = []
	for (const [rawKey, value] of Object.entries(metadata)) {
		if (value !== undefined && value !== null && value !== false) {
			const key = rawKey.trim()
			if (!/^[\w.-]+$/u.test(key)) {
				throw new Error(`Invalid tus metadata key "${rawKey}"`)
			}
			parts.push(value === true ? key : `${key} ${toBase64(String(value))}`)
		}
	}
	return parts.join(',')
}

/** @description Decodes an `Upload-Metadata` header back into a record (flags become `true`). */
export const decodeTusMetadata = (
	header: null | string | undefined,
): Record<string, string | true> => {
	const out: Record<string, string | true> = {}
	if (header === null || header === undefined || header === '') {
		return out
	}
	for (const pair of header.split(',')) {
		const [key, value] = pair.trim().split(/\s+/u, 2)
		if (key !== undefined && key !== '') {
			out[key] = value === undefined ? true : Buffer.from(value, 'base64').toString('utf8')
		}
	}
	return out
}

/**
 * @description Normalises a requested chunk size to something Cloudflare accepts:
 * a multiple of 256 KiB, between 5 MiB and 200 MiB.
 */
export const normalizeTusChunkSize = (requested: number = TUS_DEFAULT_CHUNK_SIZE): number => {
	if (!Number.isFinite(requested) || requested <= 0) {
		return TUS_DEFAULT_CHUNK_SIZE
	}
	const clamped = Math.min(Math.max(requested, TUS_MIN_CHUNK_SIZE), TUS_MAX_CHUNK_SIZE)
	return Math.floor(clamped / TUS_CHUNK_MULTIPLE) * TUS_CHUNK_MULTIPLE
}
