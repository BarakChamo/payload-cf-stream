import { describe, expect, it } from 'vitest'

import { releaseChangelog, releaseNotes } from '../../scripts/release.js'

const changelog = `# Changelog

## Unreleased

- Added a thing.
- Fixed another.

## 0.1.1 (2026-12-02)

- First release on npm.

## 0.1.0 (2026-12-01)

Initial release.
`

describe('releaseChangelog', () => {
  it('moves Unreleased entries under the new version and keeps an empty Unreleased section', () => {
    const out = releaseChangelog(changelog, '0.2.0', '2027-01-15')
    expect(out).toContain('## Unreleased\n\n## 0.2.0 (2027-01-15)\n\n- Added a thing.\n- Fixed another.\n\n## 0.1.1 (2026-12-02)')
    expect(releaseNotes(out, '0.2.0')).toBe('- Added a thing.\n- Fixed another.\n')
    expect(releaseNotes(out, '0.1.1')).toBe('- First release on npm.\n')
  })

  it('accepts prerelease versions', () => {
    const out = releaseChangelog(changelog, '0.2.0-beta.0', '2027-01-15')
    expect(releaseNotes(out, '0.2.0-beta.0')).toContain('Added a thing')
  })

  it('refuses an empty Unreleased section', () => {
    const released = releaseChangelog(changelog, '0.2.0', '2027-01-15')
    expect(() => releaseChangelog(released, '0.2.1', '2027-01-16')).toThrow(/is empty/)
  })

  it('refuses a version that already has a section', () => {
    expect(() => releaseChangelog(changelog, '0.1.1', '2027-01-15')).toThrow(/already has a section/)
  })

  it('refuses a missing Unreleased section and invalid versions', () => {
    expect(() => releaseChangelog('# Changelog\n\n## 0.1.0 (x)\n\n- a\n', '0.2.0', 'd')).toThrow(/no "## Unreleased"/)
    expect(() => releaseChangelog(changelog, 'v0.2', 'd')).toThrow(/Not a semver/)
  })
})

describe('releaseNotes', () => {
  it('returns the last section in the file', () => {
    expect(releaseNotes(changelog, '0.1.0')).toBe('Initial release.\n')
  })

  it('does not match a version that only shares a prefix', () => {
    expect(() => releaseNotes(changelog, '0.1')).toThrow(/no section/)
  })
})
