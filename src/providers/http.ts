/** @description HTTP helpers shared by the provider REST clients. */

export const sleep = async (ms: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})

/**
 * @description Swallows a rejection: for best-effort cleanup (deleting a half-created video,
 * draining a response body) whose failure must not mask the original outcome.
 */
export const ignoreError = (): void => {
	// Intentionally empty: the failure is irrelevant to the caller.
}

const stringField = (value: unknown, key: string): string | undefined => {
	if (typeof value !== 'object' || value === null) {
		return undefined
	}
	const field: unknown = Reflect.get(value, key)
	return typeof field === 'string' ? field : undefined
}

/**
 * @description The most useful detail of a failed `fetch`: undici puts the system error (e.g.
 * `ECONNREFUSED`) in `cause`.
 */
export const networkErrorDetail = (error: unknown): string => {
	const cause: unknown =
		typeof error === 'object' && error !== null ? Reflect.get(error, 'cause') : undefined
	return (
		stringField(cause, 'code') ??
		stringField(cause, 'message') ??
		stringField(error, 'message') ??
		(typeof error === 'string' ? error : 'unknown error')
	)
}

/**
 * @description Bytes as a fetch body: the same view when they sit in an `ArrayBuffer`, a copy when
 * they sit in a `SharedArrayBuffer` (which `BodyInit` doesn't take).
 */
export const toBodyBytes = (file: Uint8Array): Uint8Array<ArrayBuffer> => {
	const { buffer } = file
	return buffer instanceof ArrayBuffer
		? new Uint8Array(buffer, file.byteOffset, file.byteLength)
		: Uint8Array.from(file)
}

/** @description A file as a Blob, without copying bytes that already sit in an `ArrayBuffer`. */
export const toBlob = (file: Blob | Uint8Array): Blob =>
	file instanceof Blob ? file : new Blob([toBodyBytes(file)])
