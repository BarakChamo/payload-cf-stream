/**
 * Local development & testing utilities (Node only).
 * `startFakeStream()` runs an in-memory Cloudflare Stream emulator – no account or network required.
 */
export { FakeStream, startFakeStream } from '../testing/fakeStream.js'
export type { FakeStreamOptions, FakeStreamRequestLog } from '../testing/fakeStream.js'
