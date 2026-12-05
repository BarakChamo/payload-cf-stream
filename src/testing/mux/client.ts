/** @description Talking to a fake Mux running in another process. */
import { isRecord, trimTrailingSlashes } from '../shared/http.js'

/** @description The body of `POST /system/v1/signing-keys`: the new key's id and private key. */
const signingKeyOf = (body: unknown): { keyId: string; privateKey: string } | null => {
	const data = isRecord(body) ? body.data : undefined
	if (!isRecord(data) || typeof data.id !== 'string' || typeof data.private_key !== 'string') {
		return null
	}
	return { keyId: data.id, privateKey: data.private_key }
}

/**
 * @description Asks a fake running at `url` for a signing key, as `POST /system/v1/signing-keys`
 * does at Mux.
 */
export const requestSigningKey = async (
	url: string,
	tokenId: string,
	tokenSecret: string,
): Promise<{ keyId: string; privateKey: string }> => {
	const credentials = Buffer.from(`${tokenId}:${tokenSecret}`).toString('base64')
	const res = await fetch(`${trimTrailingSlashes(url)}/system/v1/signing-keys`, {
		headers: { authorization: `Basic ${credentials}` },
		method: 'POST',
	})
	if (!res.ok) {
		throw new Error(`FakeMux: could not create a signing key (HTTP ${res.status})`)
	}
	const body: unknown = await res.json()
	const key = signingKeyOf(body)
	if (!key) {
		throw new Error('FakeMux: unexpected signing key response')
	}
	return key
}
