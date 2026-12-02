// @ts-check
import tseslint from 'typescript-eslint'

/** Keep in sync with DEV_ONLY_PROVIDER_PACKAGES in scripts/check-dist.ts. */
const DEV_ONLY_PROVIDER_PACKAGES = ['cloudflare', '@mux/ts']

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', '.tmp/**', 'dev/.next/**', 'dev/.next-e2e*/**', 'dev/app/(payload)/**', 'dev/payload-types.ts', 'src/providers/bunny/openapi.ts','test-results/**', 'playwright-report/**'],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Provider SDKs are dev dependencies for their types only: users never install them, so the
    // published code must not import them at runtime (scripts/check-dist.ts double-checks dist/).
    files: ['src/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: DEV_ONLY_PROVIDER_PACKAGES.map((name) => ({
            allowTypeImports: true,
            message: `${name} is a dev-only dependency: use \`import type\`, and keep its types out of public declarations.`,
            name,
          })),
          patterns: DEV_ONLY_PROVIDER_PACKAGES.map((name) => ({
            allowTypeImports: true,
            group: [`${name}/*`],
            message: `${name} is a dev-only dependency: use \`import type\`, and keep its types out of public declarations.`,
          })),
        },
      ],
    },
  },
  {
    files: ['src/bin/**', 'scripts/**', 'test/**'],
    rules: { 'no-console': 'off' },
  },
)
