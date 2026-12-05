# Contributing

Thanks for helping! Bug reports, docs fixes and pull requests are all welcome. For a larger feature, open an issue first so we can agree on the shape before you build it. [ROADMAP.md](./ROADMAP.md) lists what's planned.

## Setup

You need Node 22.23+, 24.22+ or 26.13+, and [Bun](https://bun.sh) for installs (the lockfile is `bun.lock`). Everything else runs on Node.

```bash
bun install
npm run dev          # admin at http://payload-video-streaming.localhost/admin, against the fake provider
```

Use Bun only to install dependencies (`bun install`, `bun add`); run everything else with Node and the npm scripts (Vitest, Playwright, tsx).

You don't need a provider account, Docker or a database server. The dev app and the tests use SQLite, an in-memory MongoDB, an embedded Postgres and built-in fakes of the provider APIs.

### The dev app

```bash
npm run dev          # http://payload-video-streaming.localhost/admin (auto-login dev@payloadcms.com / test)
npm run dev:direct   # the same without portless: http://localhost:3000/admin
```

- **Database:** a SQLite file.
- **Provider:** `VIDEO_PROVIDER` picks it: `cloudflare` (the default), `mux` or `bunny`.
- **Fake provider:** without credentials for that provider in `.env` (see [`.env.example`](./.env.example)), or with `VIDEO_FAKE=1`, it also starts the **fake provider**: an in-memory emulator of the provider's API, uploads and delivery.
- **Examples:** the routes under `/examples/…` render the pages in [`examples/frontend`](./examples/frontend).

About portless:

- **Named URLs:** `npm run dev` goes through [portless](https://github.com/vercel-labs/portless), which gives the app a stable named URL instead of a port, and gives the fake its own (`fake.payload-video-streaming.localhost`).
- **Certificates:** portless serves HTTPS and asks for `sudo` once to trust its certificate authority. For plain HTTP without `sudo`, run `npx portless proxy start --unprivileged` first.
- **Without portless:** `PORTLESS=0 npm run dev` skips it.

### Tests

```bash
npm run test:unit                    # pure modules
npm run test:int                     # real Payload + a fake provider; TEST_DB=sqlite|mongodb|postgres, TEST_PROVIDER=cloudflare|mux|bunny
npm run test:e2e                     # Playwright, admin UI and frontend against the fake; VIDEO_PROVIDER=cloudflare|mux|bunny
npm run test:live                    # real provider APIs, each only when its credentials are in .env
npm run test:payload3                # everything against Payload 3
```

MongoDB and Postgres run as local processes, so no Docker is needed. [TESTING.md](./TESTING.md) has the full report.

## Before you open a pull request

```bash
npm run fix                          # format (oxfmt), apply safe lint fixes (oxlint), fix Markdown (rumdl)
npm run check                        # format, lint, Markdown, knip, typecheck, unit and integration tests
npm run check:all                    # check, plus E2E, build and the package check
npm run test:payload3                # if you touched anything version-sensitive
```

`npm run check` runs, in order:

| Step | Command | What it enforces |
| --- | --- | --- |
| Format | `npm run format:check` | [oxfmt](https://oxc.rs/docs/guide/usage/formatter): tabs, 100 columns, single quotes, no semicolons, sorted imports and `package.json` (`.oxfmtrc.json`) |
| Lint | `npm run lint` | [oxlint](https://oxc.rs/docs/guide/usage/linter) with every category as an error and type-aware rules (`.oxlintrc.json`). Disable a rule on one line only when it's wrong there, with a reason: `// oxlint-disable-next-line <rule> -- <why>` |
| Markdown | `npm run lint:md` | [rumdl](https://github.com/rvben/rumdl) (`.rumdl.toml`); prose lines aren't wrapped |
| Dead code | `npm run knip` | [knip](https://knip.dev): unused files, exports and dependencies (`knip.jsonc`) |
| Duplicated code | `npm run lint:dup` | [jscpd](https://github.com/kucherenko/jscpd): no copied blocks of 10+ lines (`.jscpd.json`). Examples that users copy may repeat a pattern on purpose (the page fetch, the player markup, a standalone `payload.config.ts`), and Payload's generated admin routes match each other; those files are listed in `ignore` |
| Types | `npm run typecheck` | `tsc` in strict mode: tests, the dev app and `examples/` (with the dev app's generated `dev/payload-types.ts`, which `check` regenerates), and `src/` alone with the build config, which never uses generated types |
| Tests | `npm run test:unit`, `npm run test:int` | `TEST_DB=mongodb` or `TEST_DB=postgres` and `TEST_PROVIDER=mux` or `bunny` try other databases and providers |

`npm run check:dependencies` audits the production dependency tree for high-severity advisories (CI runs it too).

`npm run setup:hooks` turns on a pre-commit hook that formats-checks and lints the staged files.

Formatting-only commits are listed in `.git-blame-ignore-revs`; run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once so `git blame` skips them.

CI runs all of these on Payload 3 and Payload 4 across SQLite, MongoDB and Postgres for every provider, and every check must pass before a pull request can merge. [TESTING.md](./TESTING.md) explains what each suite covers.

The live provider suite (`npm run test:live`) uploads real videos and needs credentials in `.env` (see `.env.example`). It cleans up after itself. Contributors don't need to run it. Maintainers run it before releases.

## Guidelines

- **Support both Payload versions.** Code goes through the small compatibility helpers in `src/utils` wherever Payload 3 and 4 differ. Never import from `next/*` in the components; use `@payloadcms/ui`.
- **Admin UI: use Payload's components and tokens.**
  - Use the building blocks in `src/components/ui.tsx`: Payload's `Button` and `Pill`, plus `Notice` and `Progress`. Use `CopyToClipboard` and `ShimmerEffect` from `@payloadcms/ui`.
  - Style with the `pvs-` classes in `src/components/styles.css`. It maps Payload 4 tokens with Payload 3 fallbacks; no inline colors or hard-coded spacing.
  - Panels are container queries (`pvs-container`), so check narrow widths and dark mode. The admin E2E suite runs on both Payload versions.
- **Add tests with every change.** Unit tests cover pure modules, integration tests cover anything that touches Payload, and E2E tests cover admin UI behaviour. If you add a provider API call, also teach that provider's fake (`src/testing/<provider>.ts`, e.g. `src/testing/cloudflare.ts`) to handle it. Provider-neutral behaviour is tested in `test/int`; provider-specific behaviour in `test/int/<provider>` and `test/unit/<provider>`.
- **Update the docs.** New options go in [docs/configuration.md](./docs/configuration.md), and user-visible changes get a line under "Unreleased" in [CHANGELOG.md](./CHANGELOG.md).
- **Keep the core provider-neutral.** The core (`src/core`, `src/service.ts`, `src/collection.ts`, `src/endpoints`) never imports a provider. Provider code lives in `src/providers/<provider>` and is reached only through the `VideoProvider` interface and its `capabilities`.
- **Dependency policy: REST at runtime, SDKs for types only.**
  - Providers are called through their REST APIs with `fetch`. No provider SDK is a dependency or a peer dependency; `tus-js-client` stays the only runtime dependency, and the browser uploader imports it lazily.
  - Provider SDKs (`cloudflare`, later `@mux/ts`) may be `devDependencies`, used only with `import type` (see `src/providers/cloudflare/sdk-compat.ts`). An oxlint `no-restricted-imports` rule rejects runtime imports, and public types stay the plugin's own.
  - `npm run check:dist` (after `npm run build`, also in CI) fails if any file in `dist/` references a dev-only provider package, or if the unpacked size from `npm pack --dry-run` grows past the budget in `scripts/check-dist.ts`. Raise the budget only on purpose. New provider SDKs go in `DEV_ONLY_PROVIDER_PACKAGES` there and in `.oxlintrc.json`.

## Releasing (maintainers)

Releases run entirely on GitHub Actions. Nobody publishes from their own machine.

1. Make sure the changes in the release are listed under `## Unreleased` in [CHANGELOG.md](./CHANGELOG.md).
2. In the repository's **Actions** tab, run **Prepare release** and choose a bump: `patch`, `minor`, `major`, or a `pre*` bump with an identifier such as `beta`. You can also give an exact version. The workflow bumps `package.json`, moves the "Unreleased" entries under the new version, opens a `Release vX.Y.Z` pull request and starts CI on it.
3. Review the pull request. Edit `CHANGELOG.md` on the branch if the notes need work.
4. Merge it once CI passes. The **Release** workflow then:
   - publishes the package to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers), with no token and with a provenance statement. Prereleases go to the dist-tag named by their identifier, e.g. `npm install payload-video-streaming@beta`.
   - tags `vX.Y.Z`.
   - creates the GitHub release, using the changelog section as notes and attaching the package tarball.

If a release stops halfway, for example because npm was unavailable, run **Release** from the Actions tab. It skips whatever is already done.

The publish job runs in the `npm` GitHub environment, which only `main` can use. On npm, the package's trusted publisher is this repository's `release.yml` workflow with the `npm` environment.

**First `payload-video-streaming` release.** `package.json` is at `0.0.0` until then, so merging the rename publishes nothing (the Release workflow stops because the changelog has no `0.0.0` section). Run **Prepare release** with the exact version `0.1.0-beta.0`. Trusted publishing can only be configured for a package that exists on npm, so the very first publish needs the `NPM_TOKEN` repository secret (the workflow falls back to it); configure the trusted publisher for `payload-video-streaming` right after.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
