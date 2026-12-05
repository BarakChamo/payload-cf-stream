import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
	checkUnpackedSize,
	DEV_ONLY_PROVIDER_PACKAGES,
	findForbiddenImports,
	moduleSpecifiers,
	readDistFiles,
} from '../../scripts/check-dist.js'

describe('findForbiddenImports', () => {
	it('finds every import form of a dev-only package and its subpaths', () => {
		const files = [
			{ content: "import Cloudflare from 'cloudflare'\n", path: 'a.js' },
			{
				content: 'export type { Video } from "cloudflare/resources/stream/stream";',
				path: 'a.d.ts',
			},
			{ content: "const sdk = await import('cloudflare')", path: 'b.js' },
			{ content: "const m = require('@mux/ts/resources')", path: 'c.cjs' },
			{ content: "import '@mux/ts'", path: 'd.js' },
			{ content: 'export declare const x: import("cloudflare").Video', path: 'e.d.ts' },
		]
		expect(findForbiddenImports(files)).toStrictEqual([
			{ path: 'a.js', specifier: 'cloudflare' },
			{ path: 'a.d.ts', specifier: 'cloudflare/resources/stream/stream' },
			{ path: 'b.js', specifier: 'cloudflare' },
			{ path: 'c.cjs', specifier: '@mux/ts/resources' },
			{ path: 'd.js', specifier: '@mux/ts' },
			{ path: 'e.d.ts', specifier: 'cloudflare' },
		])
	})

	it('ignores our own entry points, look-alike packages and plain strings', () => {
		const files = [
			{
				content: "import { cloudflareStream } from 'payload-video-streaming/cloudflare'",
				path: 'a.js',
			},
			{
				content:
					"import x from 'cloudflare-utils'\nimport y from './providers/cloudflare/provider.js'",
				path: 'b.js',
			},
			{ content: "const provider = 'cloudflare'; const id = { id: '@mux/ts' }", path: 'c.js' },
		]
		expect(findForbiddenImports(files)).toStrictEqual([])
	})

	it('covers the provider SDKs', () => {
		expect(DEV_ONLY_PROVIDER_PACKAGES).toStrictEqual(
			expect.arrayContaining(['cloudflare', '@mux/ts']),
		)
		expect(moduleSpecifiers("import a from 'a'; export * from \"b\"; require('c')")).toStrictEqual([
			'a',
			'b',
			'c',
		])
	})

	it('reads text files recursively, source maps included', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'check-dist-'))
		try {
			await mkdir(path.join(dir, 'nested'))
			await writeFile(path.join(dir, 'index.js'), "import 'cloudflare'")
			await writeFile(path.join(dir, 'nested', 'x.d.ts'), 'export {}')
			await writeFile(
				path.join(dir, 'nested', 'x.js.map'),
				'{"sourcesContent":["import type { V } from \'cloudflare\'"]}',
			)
			await writeFile(path.join(dir, 'logo.png'), 'binary')
			const files = readDistFiles(dir)
			expect(files.map((f) => f.path).toSorted()).toStrictEqual([
				'index.js',
				path.join('nested', 'x.d.ts'),
				path.join('nested', 'x.js.map'),
			])
			expect(
				findForbiddenImports(files)
					.map((f) => f.path)
					.toSorted(),
			).toStrictEqual(['index.js', path.join('nested', 'x.js.map')])
		} finally {
			await rm(dir, { force: true, recursive: true })
		}
	})
})

/** @description `npm pack --json` output for a package of `unpackedSize` bytes. */
const pack = (unpackedSize: number) =>
	JSON.stringify([{ entryCount: 10, name: 'payload-video-streaming', size: 1, unpackedSize }])

describe('checkUnpackedSize', () => {
	it('passes within the budget and fails above it', () => {
		expect(checkUnpackedSize(pack(1000), 1000)).toMatchObject({ ok: true, size: 1000 })
		const over = checkUnpackedSize(pack(1001), 1000)
		expect(over).toMatchObject({ ok: false, size: 1001 })
		expect(over.message).toMatch(/exceeds the 1\.0 kB budget/u)
	})

	it('accepts a single object and rejects output without a size', () => {
		expect(checkUnpackedSize(JSON.stringify({ unpackedSize: 5 }), 10).ok).toBe(true)
		expect(() => checkUnpackedSize('[]')).toThrow(/unpackedSize/u)
	})
})
