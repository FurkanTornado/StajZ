# StajZ

StajZ is a synthetic-data internship management MVP. The workspace contains a React/Vite web app, a Fastify API, a PostgreSQL-backed worker, and shared contracts and adapters.

## Local setup

Requirements: Node.js 22 or newer, PostgreSQL 16 or newer, and `createdb`/`psql` on `PATH`.

```sh
npx pnpm@10.25.0 install --frozen-lockfile
createdb stajz_local
```

The database name must start with `stajz_`. Apply schema and synthetic demo records from the workspace root:

```sh
DATABASE_URL=postgresql://localhost:5432/stajz_local npx pnpm@10.25.0 db:migrate
DATABASE_URL=postgresql://localhost:5432/stajz_local npx pnpm@10.25.0 db:seed
```

Copy `.env.example` to `.env` and adjust `DATABASE_URL` if your PostgreSQL connection differs. Load those values into each terminal before starting services:

```sh
set -a
source .env
set +a
```

Run these in separate terminals:

```sh
npx pnpm@10.25.0 dev:api
npx pnpm@10.25.0 dev:worker
npx pnpm@10.25.0 dev:web
```

Open `http://127.0.0.1:5173`. Set `DEMO_SCENARIOS_ENABLED=true` for the local demo login. Available synthetic accounts are `student-a`, `student-b`, `commission-a`, `commission-b`, and `demo-admin`.

`AI_PROVIDER_MODE` defaults to `disabled`. In that mode, deterministic document rules and the application workflow continue; AI-dependent analysis is recorded as `technical_error` for human review, and chatbot requests return a controlled unavailable response. Set `AI_PROVIDER_MODE=mock` to enable deterministic mock chat and document analysis for a demo. Mock results are labelled as mock and are not model measurements. No real model endpoint or cloud AI fallback is enabled.

Queued document analysis records reflect the configured `AI_PROVIDER_MODE` immediately, including disabled mode while the job is waiting. Once analysis completes, the worker's execution record is retained.

## Checks

```sh
npx pnpm@10.25.0 check
npx pnpm@10.25.0 build:web
npx pnpm@10.25.0 test:postgres
npx pnpm@10.25.0 test:integration
npx pnpm@10.25.0 test:security
```

PostgreSQL, integration, and security tests use `TEST_DATABASE_URL`. If it is not set, PostgreSQL-dependent suites are reported as skipped. Use a database whose name starts with `stajz_test_`; never point tests at a local demo or personal database. The optional pgvector test is skipped when the extension is not installed.

For the browser suite, create a dedicated database and run the test command:

```sh
createdb stajz_test_g13p01e2e
TEST_DATABASE_URL=postgresql://localhost:5432/stajz_test_g13p01e2e npx pnpm@10.25.0 test:e2e
```

`test:e2e` migrates and seeds that database, starts and stops its own API, worker, and web processes, and runs `desktop-chromium` and `mobile-390-chromium`. It first exercises mock mode and then runs the disabled-mode workflow. The default test ports are API `3213` and web `5213`; set `API_PORT` and `WEB_PORT` to free ports to change them. Browser tests use local file storage; MinIO is not part of this run.

## Scope notes

10.000 kullanıcı geleceğe dönük kapasite senaryosudur, ölçüm sonucu değildir. 100.000 kullanıcı yük testi MVP kapsamı dışındadır. Ölçüm raporu olmadan doğruluk veya kapasite sonucu iddia edilmez.
