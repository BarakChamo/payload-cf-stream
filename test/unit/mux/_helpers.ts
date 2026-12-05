/** @description Helpers shared by the Mux unit suites. */
import type { MuxVideoProvider } from '../../../src/providers/mux/provider.js'
import { muxVideo } from '../../../src/providers/mux/provider.js'
import type { MuxAsset } from '../../../src/providers/mux/types.js'
import { FakeMux } from '../../../src/testing/mux.js'
import { defined } from '../../helpers/defined.js'

/** @description Starts an in-process fake Mux that leaves uploads unprocessed. */
export const startFakeMux = async (): Promise<FakeMux> =>
	new FakeMux({ autoProcess: false }).start()

/** @description Clears the fake and returns a fresh signing provider pointed at it. */
export const resetFakeMux = (fake: FakeMux): MuxVideoProvider => {
	fake.reset()
	return muxVideo({ ...fake.providerOptions, ...fake.localSigningOptions() })
}

/** @description A ready Mux asset `a1`, with `partial` over it. */
export const muxAsset = (partial: Partial<MuxAsset> = {}): MuxAsset => ({
	id: 'a1',
	status: 'ready',
	...partial,
})

/**
 * @description `value` as an instance of `ctor`, failing the test with a clear message when it is
 * not one (for errors the code under test returns or throws as `unknown`).
 */
export const instanceOf = <T>(value: unknown, ctor: abstract new (...args: never[]) => T): T => {
	if (!(value instanceof ctor)) {
		throw new TypeError(`expected an instance of ${ctor.name}, got ${String(value)}`)
	}
	return value
}

/**
 * @description The error `run` throws or rejects with, failing the test when it settles without
 * one.
 */
export const caught = async (run: () => unknown): Promise<unknown> => {
	try {
		await run()
	} catch (error) {
		return error
	}
	throw new Error('expected an error')
}

/** @description The URLs of a playback result, which the playback is expected to carry. */
export const urlsOf = async <T extends { urls?: unknown }>(
	pending: Promise<T>,
): Promise<NonNullable<T['urls']>> => {
	const playback = await pending
	return defined(playback.urls, 'playback urls')
}
