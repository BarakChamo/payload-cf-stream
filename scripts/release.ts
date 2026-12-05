/**
 * @description Changelog helpers for the release workflows.
 *
 * Tsx scripts/release.ts changelog <version> [date] move "## Unreleased" entries under "##
 * <version> (<date>)" tsx scripts/release.ts notes <version> print that version's changelog
 * section.
 */
import { readFile, writeFile } from 'node:fs/promises'

const UNRELEASED = '## Unreleased'

const sectionBounds = (
	changelog: string,
	heading: RegExp,
): null | { bodyStart: number; end: number; start: number } => {
	const lines = changelog.split('\n')
	let offset = 0
	let start = -1
	let bodyStart = -1
	for (const line of lines) {
		if (start === -1 && heading.test(line)) {
			start = offset
			bodyStart = offset + line.length + 1
		} else if (start !== -1 && line.startsWith('## ')) {
			return { bodyStart, end: offset, start }
		}
		offset += line.length + 1
	}
	return start === -1 ? null : { bodyStart, end: changelog.length, start }
}

const escape = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)

/**
 * @description Moves the "Unreleased" entries under a new version heading and leaves an empty
 * "Unreleased" section on top.
 */
export const releaseChangelog = (changelog: string, version: string, date: string): string => {
	if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
		throw new Error(`Not a semver version: ${version}`)
	}
	if (sectionBounds(changelog, new RegExp(`^## ${escape(version)}(?: |$)`, 'u'))) {
		throw new Error(`CHANGELOG.md already has a section for ${version}`)
	}
	const unreleased = sectionBounds(changelog, /^## Unreleased\s*$/u)
	if (!unreleased) {
		throw new Error(`CHANGELOG.md has no "${UNRELEASED}" section`)
	}
	const body = changelog.slice(unreleased.bodyStart, unreleased.end).trim()
	if (!body) {
		throw new Error(
			`The "${UNRELEASED}" section of CHANGELOG.md is empty. Add the changes in this release first.`,
		)
	}
	return `${changelog.slice(
		0,
		unreleased.start,
	)}${UNRELEASED}\n\n## ${version} (${date})\n\n${body}\n\n${changelog.slice(unreleased.end)}`
}

/** @description The body of a version's changelog section, used as GitHub release notes. */
export const releaseNotes = (changelog: string, version: string): string => {
	const bounds = sectionBounds(changelog, new RegExp(`^## ${escape(version)}(?: |$)`, 'u'))
	if (!bounds) {
		throw new Error(`CHANGELOG.md has no section for ${version}`)
	}
	const body = changelog.slice(bounds.bodyStart, bounds.end).trim()
	if (!body) {
		throw new Error(`The CHANGELOG.md section for ${version} is empty`)
	}
	return `${body}\n`
}

const main = async () => {
	const [command, version, date = new Date().toISOString().slice(0, 10)] = process.argv.slice(2)
	const file = new URL('../CHANGELOG.md', import.meta.url)
	try {
		if (version === undefined || version === '') {
			throw new Error('Usage: release.ts <changelog|notes> <version> [date]')
		}
		const changelog = await readFile(file, 'utf8')
		if (command === 'changelog') {
			await writeFile(file, releaseChangelog(changelog, version, date))
			console.log(`CHANGELOG.md: moved Unreleased entries under ${version} (${date})`)
		} else if (command === 'notes') {
			process.stdout.write(releaseNotes(changelog, version))
		} else {
			throw new Error(`Unknown command: ${command}`)
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error))
		process.exit(1)
	}
}

if (process.argv[1] === import.meta.filename) {
	void main()
}
