# Test suites

`scenarios/ac-scenarios.ts` is the evidence map for the 17 acceptance scenarios in `project_context/requirements/kapsam_matrisi.md` §3. Each active ID names the source file containing its real test. Sixteen scenarios are active; only AC-10-S1 is skipped because a mock cannot prove real-model performance.

## Commands

```sh
npx pnpm@10.25.0 check
npx pnpm@10.25.0 test:postgres
npx pnpm@10.25.0 test:integration
npx pnpm@10.25.0 test:security
npx pnpm@10.25.0 build:web
```

PostgreSQL, integration, and security tests require `TEST_DATABASE_URL` to point to a migrated database named with the `stajz_test_` prefix. Without that variable, PostgreSQL-dependent tests are explicitly skipped; the catalog and documentation checks still run. Use synthetic records only. Existing application-route tests live beside the route implementations under `apps/api/src/**/*.postgres.test.ts` and run with `test:postgres`.

The catalog test checks that every active scenario points to a source test and that no acceptance scenario besides AC-10-S1 is left inactive. AC-06-S1 captures every route registered by the same six modules as `apps/api/src/server.ts`. Ownership-controlled and role-authorized parameterized routes share one table whose rows also build the requests, so every listed route is called; public knowledge routes are listed separately. Together they must match the registrations, so a new parameterized route fails until it is added.

## Browser suite

Create a dedicated test database, then run the complete suite with one command:

```sh
createdb stajz_test_g13p01e2e
TEST_DATABASE_URL=postgresql://localhost:5432/stajz_test_g13p01e2e npx pnpm@10.25.0 test:e2e
```

The runner migrates and seeds the database, starts the API, worker, and web server, and stops only those processes when Playwright exits. It runs `desktop-chromium` and `mobile-390-chromium` sequentially in mock mode, then repeats the disabled-mode scenario in both projects. It refuses a non-`stajz_test_` database and refuses to start over occupied ports. Defaults are API `3213` and web `5213`; override with `API_PORT` and `WEB_PORT`.

The browser suite uses real HTTP routes, the real worker, and local document storage. MinIO is unavailable locally, so its storage-backed AC-08 variant is `NOT_RUN`. It measures a small synthetic batch only and does not make a capacity claim.

## Fixture and skip notes

- `fixtures/synthetic/` points to the canonical synthetic fixtures in `packages/testkit/fixtures/`.
- `packages/adapters/postgres/src/database.postgres.test.ts` includes the checked-out-client `pg_terminate_backend` regression test and runs with `test:postgres`.
- `tests/integration/connection-loss.test.ts` confirms API and worker backends are actively waiting on test-controlled PostgreSQL locks before terminating them; the worker is caught inside a transaction on a checked-out connection.
- The knowledge API PostgreSQL test checks that draft and otherwise unpublished documents return 404 from both public parameterized routes.
- `apps/worker/src/ai-config.test.ts` uses an in-process network guard to verify mock and disabled document analysis make no outbound request (GR-020).
- The optional pgvector adapter test skips explicitly if the local PostgreSQL instance does not have `vector` installed.
- AC-10-S1 remains `NOT_RUN`: no candidate real model, hardware profile, or benchmark run is available in this provider-free phase.
