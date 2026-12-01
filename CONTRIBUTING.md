# Contributing

Thanks for helping! Bug reports, docs fixes and pull requests are all welcome. For a larger feature, open an issue first so we can agree on the shape before you build it. [ROADMAP.md](./ROADMAP.md) lists what's planned.

## Setup

You need Node 22.23+, 24.22+ or 26.13+, and [Bun](https://bun.sh) for installs (the lockfile is `bun.lock`). Everything else runs on Node.

```bash
bun install
npm run dev          # admin at http://payload-cf-stream.localhost/admin, against the fake Stream server
```

You don't need a Cloudflare account, Docker or a database server. The dev app and the tests use SQLite, an in-memory MongoDB, an embedded Postgres and a built-in fake of the Stream API. See [Local development](./README.md#local-development-no-containers-no-cloudflare-account) for details.

## Before you open a pull request

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:int                     # TEST_DB=mongodb or TEST_DB=postgres to try other databases
npm run test:e2e                     # if you changed anything in src/components
npm run test:payload3                # if you touched anything version-sensitive
```

CI runs all of these on Payload 3 and Payload 4 across SQLite, MongoDB and Postgres, and every check must pass before a pull request can merge. [TESTING.md](./TESTING.md) explains what each suite covers.

The live Cloudflare suite (`npm run test:live`) uploads real videos and needs credentials in `.env` (see `.env.example`). It cleans up after itself. Contributors don't need to run it. Maintainers run it before releases.

## Guidelines

- **Support both Payload versions.** Code goes through the small compatibility helpers in `src/utils` wherever Payload 3 and 4 differ. Never import from `next/*` in the components; use `@payloadcms/ui`.
- **Add tests with every change.** Unit tests cover pure modules, integration tests cover anything that touches Payload, and E2E tests cover admin UI behaviour. If you add a Cloudflare API call, also teach the fake server (`src/testing/fakeStream.ts`) to handle it.
- **Update the docs.** New options go in the README options table, and user-visible changes get a line under "Unreleased" in [CHANGELOG.md](./CHANGELOG.md).
- **Keep dependencies light.** The plugin talks to Cloudflare with `fetch`, so please don't add a Cloudflare SDK.

## Releasing (maintainers)

1. Move the "Unreleased" changelog entries under a new version heading, e.g. `## 0.2.0 (2027-01-15)`.
2. Bump `version` in `package.json` to match and commit.
3. Run `git tag v0.2.0 && git push origin main v0.2.0`. The release workflow checks the tag matches `package.json`, runs the checks, builds the package and creates a GitHub release with the tarball attached.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
