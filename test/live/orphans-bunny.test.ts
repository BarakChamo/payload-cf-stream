import { describe } from 'vitest'

import { liveOrphanCleanup } from './orphans.shared.js'

const { enabled, suite, title } = liveOrphanCleanup('bunny')

describe.skipIf(!enabled)(title, () => {
	suite()
})
