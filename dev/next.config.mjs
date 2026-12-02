import { withPayload } from '@payloadcms/next/withPayload'

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Separate build dirs let `npm run dev` and the E2E suite run at the same time
  // (Next allows one dev server per distDir).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Served through portless at http(s)://payload-video-streaming.localhost (and worktree subdomains).
  allowedDevOrigins: ['*.localhost', '*.payload-video-streaming.localhost'],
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
