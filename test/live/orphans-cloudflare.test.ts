import { describe } from 'vitest'

import { liveOrphanCleanup } from './orphans.shared.js'

const { enabled, suite, title } = liveOrphanCleanup('cloudflare')

describe.skipIf(!enabled)(title, () => {
	suite()
})
