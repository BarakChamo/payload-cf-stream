import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** @description True when an environment variable is set to a non-empty string (as `||` treats it). */
export const isSet = (value: string | undefined): value is string =>
	value !== undefined && value !== ''

/** @description An environment variable, or `fallback` when it is unset or empty. */
export const envOr = (name: string, fallback: string): string => {
	const value = process.env[name]
	return isSet(value) ? value : fallback
}

const readEnvFile = (file: string): null | string => {
	try {
		// oxlint-disable-next-line node/no-sync -- the env must be loaded before the (synchronously evaluated) config and test files read it, and top-level await is not allowed either
		return readFileSync(file, 'utf8')
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
			return null
		}
		throw error
	}
}

/** @description Loads the repo-root .env (without overriding existing variables). */
export const loadDevEnv = () => {
	const dirname = path.dirname(fileURLToPath(import.meta.url))
	const content = readEnvFile(path.resolve(dirname, '../../.env'))
	if (content === null) {
		return
	}
	for (const line of content.split(/\r?\n/u)) {
		const match = /^\s*(?<name>[A-Z0-9_]+)\s*=\s*(?<value>.*)\s*$/u.exec(line)
		const name = match?.groups?.name
		const value = match?.groups?.value
		if (name !== undefined && value !== undefined && process.env[name] === undefined) {
			process.env[name] = value.replaceAll(/^['"]|['"]$/gu, '')
		}
	}
}
