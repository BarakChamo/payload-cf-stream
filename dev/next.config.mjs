import { withPayload } from '@payloadcms/next/withPayload'

/**
 * @typedef { { resolve: { extensionAlias?: Record<string, string[]> } } } WebpackConfig The part of
 *   webpack's configuration this file changes (Next types the whole object as `any`).
 */

const distDir = process.env.NEXT_DIST_DIR

/** @type { import('next').NextConfig } */
const nextConfig = {
	// Separate build dirs let `npm run dev` and the E2E suite run at the same time
	// (Next allows one dev server per distDir).
	distDir: distDir === undefined || distDir === '' ? '.next' : distDir,
	// Served through portless at http(s)://payload-video-streaming.localhost (and worktree subdomains).
	allowedDevOrigins: ['*.localhost', '*.payload-video-streaming.localhost'],
	/**
	 * @param { WebpackConfig } webpackConfig Next's webpack configuration.
	 * @returns { WebpackConfig } The same configuration, resolving `.js` imports to TypeScript
	 *   sources.
	 */
	webpack: (webpackConfig) => {
		webpackConfig.resolve.extensionAlias = {
			'.cjs': ['.cts', '.cjs'],
			'.js': ['.ts', '.tsx', '.js', '.jsx'],
			'.mjs': ['.mts', '.mjs'],
		}
		return webpackConfig
	},
	serverExternalPackages: ['mongodb-memory-server', 'embedded-postgres'],
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
