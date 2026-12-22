# Test suites

This folder defines the integration, security, and end-to-end test structure without adding fake passing tests before the API and web applications exist.

## Layout

- `scenarios/ac-scenarios.ts`: Canonical catalog of all 17 acceptance scenarios (`AC-01-S1`–`AC-10-S1`) and the phases that activate them.
- `integration/ac-scenarios.test.ts`: 14 integration-layer scenarios, visibly skipped until activated.
- `security/security-scenarios.test.ts`: 3 security-isolation scenarios (`AC-05-S2`, `AC-06-S1`, `AC-06-S2`), visibly skipped until activated.
- `integration/postgres-helper.test.ts`: Opt-in smoke test for `TestDatabaseHelper` against a local PostgreSQL instance (`STAJZ_TEST_PG=1`). Only creates and drops a database prefixed with `stajz_test_`.
- `e2e/ac-scenarios.spec.ts`: 13 browser-facing scenarios for Playwright (`desktop-chromium` and `mobile-390-chromium`), visibly skipped until UI/API phases land.
- `playwright.config.ts`: Playwright configuration scaffold (`STAJZ_WEB_URL` defaults to `http://127.0.0.1:5173`).
- `fixtures/synthetic/`: Placeholder directory pointing to canonical synthetic fixtures in `@stajz/testkit`.

## Commands

Run the standalone Vitest integration/security suite (shows skipped scenarios):

```bash
pnpm exec vitest run --config tests/vitest.config.ts
```

Run the opt-in local PostgreSQL helper smoke test:

```bash
STAJZ_TEST_PG=1 pnpm exec vitest run --config tests/vitest.config.ts tests/integration/postgres-helper.test.ts
```

Playwright (`@playwright/test`) is intentionally not installed yet. Once the UI phase adds it as a devDependency and installs Chromium:

```bash
pnpm exec playwright test -c tests/playwright.config.ts
```

## Pending root configuration updates

When root configuration ownership opens, add:
- `@playwright/test` to root `devDependencies` (for `tests/playwright.config.ts` and `tests/e2e/`).
- `tests/**/*.ts` to root `tsconfig.json` `include` (after `@playwright/test` is installed).
- Optional root scripts (`test:integration`, `test:e2e`) in `package.json`.
