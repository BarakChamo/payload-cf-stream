/**
 * @description Post-build checks for the published package (run in CI after `npm run build`):
 *
 * 1. No file in `dist/` imports a provider SDK. Those packages are dev dependencies used for types
 *    only (see the `no-restricted-imports` rule in eslint.config.js), so users never install them.
 * 2. The unpacked install size (`npm pack --dry-run --json`) stays within a budget.
 *
 * Tsx scripts/check-dist.ts # both checks.
 */
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * @description Provider packages allowed only as type-only dev dependencies. Add new provider SDKs
 * here.
 */
export const DEV_ONLY_PROVIDER_PACKAGES = ['cloudflare', '@mux/ts'] as const

/**
 * @description Unpacked size budget in bytes, about 15–25% above the size when it was set. Raise it
 * deliberately. Last set for watermarks, orphan cleanup and audio tracks (0.6.0): 1.13 MB unpacked,
 * all compiled code (providers, admin components, fakes; no source maps since 0.4.0). Since the
 * strict lint pass the built JavaScript drops comments and whitespace (`.swcrc`; names are kept,
 * and the docs ship in the .d.ts files): 1.05 MB.
 */
export const UNPACKED_SIZE_BUDGET = 1_300_000

export interface DistFile {
	content: string
	path: string
}
export interface ForbiddenImport {
	path: string
	specifier: string
}

// `from 'x'`, `import 'x'`, `import('x')`, `require('x')`, and `import("x")` in declaration files.
const SPECIFIER_RE =
	/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(?<quote>['"])(?<specifier>[^'"\n]+)\k<quote>/gu

/** @description Module specifiers a file imports or requires. */
export const moduleSpecifiers = (content: string): string[] =>
	[...content.matchAll(SPECIFIER_RE)].flatMap((m) => m.groups?.specifier ?? [])

const isPackageOrSubpath = (specifier: string, pkg: string) =>
	specifier === pkg || specifier.startsWith(`${pkg}/`)

/** @description Every import of a dev-only package in the given files. */
export const findForbiddenImports = (
	files: DistFile[],
	packages: readonly string[] = DEV_ONLY_PROVIDER_PACKAGES,
): ForbiddenImport[] =>
	files.flatMap((file) =>
		moduleSpecifiers(file.content)
			.filter((specifier) => packages.some((pkg) => isPackageOrSubpath(specifier, pkg)))
			.map((specifier) => ({ path: file.path, specifier })),
	)

export interface PackInfo {
	entryCount?: number
	name?: string
	size?: number
	unpackedSize: number
}

const kb = (n: number) => `${(n / 1000).toFixed(1)} kB`

/** @description Checks `npm pack --dry-run --json` output against the budget. */
export const checkUnpackedSize = (
	packJson: string,
	budget: number = UNPACKED_SIZE_BUDGET,
): { message: string; ok: boolean; size: number } => {
	const parsed: unknown = JSON.parse(packJson)
	const info: unknown = Array.isArray(parsed) ? (parsed as unknown[])[0] : parsed
	if (
		typeof info !== 'object' ||
		info === null ||
		!('unpackedSize' in info) ||
		typeof info.unpackedSize !== 'number'
	) {
		throw new Error('npm pack output has no unpackedSize')
	}
	const size = info.unpackedSize
	const ok = size <= budget
	return {
		message: ok
			? `unpacked size ${kb(size)} is within the ${kb(budget)} budget`
			: `unpacked size ${kb(size)} exceeds the ${kb(budget)} budget. Shrink the package, or raise UNPACKED_SIZE_BUDGET in scripts/check-dist.ts on purpose.`,
		ok,
		size,
	}
}

/**
 * @description Text files under a directory (source maps included: they embed the sources).
 * Synchronous by contract: callers (and the unit tests) use the result directly.
 */
/* oxlint-disable node/no-sync -- readDistFiles is a synchronous exported API */
export const readDistFiles = (dir: string): DistFile[] => {
	const out: DistFile[] = []
	const walk = (current: string) => {
		for (const name of readdirSync(current)) {
			const full = path.join(current, name)
			if (statSync(full).isDirectory()) {
				walk(full)
			} else if (/\.(?:[cm]?js|d\.[cm]?ts|map|css)$/u.test(name)) {
				out.push({ content: readFileSync(full, 'utf8'), path: path.relative(dir, full) })
			}
		}
	}
	walk(dir)
	return out
}
/* oxlint-enable node/no-sync */

/** @description `npm pack --dry-run --json` output for the package at `cwd`. */
const npmPackDryRun = async (cwd: string) =>
	new Promise<string>((resolve, reject) => {
		execFile(
			'npm',
			['pack', '--dry-run', '--json', '--ignore-scripts'],
			{ cwd, encoding: 'utf8' },
			(error, stdout) => {
				if (error) {
					reject(new Error(`npm pack failed: ${error.message}`, { cause: error }))
				} else {
					resolve(stdout)
				}
			},
		)
	})

const main = async () => {
	const root = path.resolve(import.meta.dirname, '..')
	const dist = path.join(root, 'dist')
	let failed = false

	const files = readDistFiles(dist)
	if (files.length === 0) {
		console.error('dist/ is empty. Run `npm run build` first.')
		process.exit(1)
	}
	const forbidden = findForbiddenImports(files)
	if (forbidden.length > 0) {
		failed = true
		console.error(
			'dist/ references dev-only provider packages (use `import type` and keep SDK types out of public types):',
		)
		for (const { path: file, specifier } of forbidden) {
			console.error(`  ${file}: ${specifier}`)
		}
	} else {
		console.log(
			`dist: ${files.length} files, no references to ${DEV_ONLY_PROVIDER_PACKAGES.join(', ')}`,
		)
	}

	const pack = await npmPackDryRun(root)
	const size = checkUnpackedSize(pack)
	;(size.ok ? console.log : console.error)(`size: ${size.message}`)
	failed ||= !size.ok

	process.exit(failed ? 1 : 0)
}

if (process.argv[1] === import.meta.filename) {
	main().catch((error: unknown) => {
		console.error(error)
		process.exit(1)
	})
}
