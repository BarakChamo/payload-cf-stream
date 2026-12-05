/** @description Helpers shared by the Bunny unit suites. */
import { bunnyStream } from '../../../src/providers/bunny/provider.js'
import type { BunnyStreamProvider } from '../../../src/providers/bunny/provider.js'
import { FakeBunnyStream } from '../../../src/testing/bunny.js'

/** @description Starts an in-process fake Bunny with fast processing. */
export const startFakeBunny = async (): Promise<FakeBunnyStream> =>
	new FakeBunnyStream({ processingDelayMs: 20 }).start()

/** @description Clears the fake and returns a fresh provider pointed at it. */
export const resetFakeBunny = (fake: FakeBunnyStream): BunnyStreamProvider => {
	fake.reset()
	return bunnyStream(fake.providerOptions)
}
