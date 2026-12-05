import { describe } from 'vitest'

import { liveOrphanCleanup } from './orphans.shared.js'

const { enabled, suite, title } = liveOrphanCleanup('mux')

describe.skipIf(!enabled)(title, () => {
	suite()
})
