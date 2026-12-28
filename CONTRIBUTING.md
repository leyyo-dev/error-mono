# Contributing

A Leyyo monorepo (the leyyo `mon` rules). Its packages live in `workspaces/<folder>` and version on
their own; the root `workspaces` field lists them in build order. The developer tools (bump, commit,
publish, banner, generate) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing
a CI runs needs it.

This repository reports errors to outside trackers. It is not where the error classes live:
`BaseError`, `DeveloperError` and the HTTP errors are in `@leyyo/core`.

## Dependencies

- `@leyyo/core` comes from the registry; it is a peer dependency of every package, and a dev
  dependency for its own tests.
- `@leyyo/error` (`workspaces/base`) is the base: every driver takes it as a peer dependency with a
  `^` range and as a dev dependency linked with `"*"`.
- Inside this repository packages resolve to their source through the `@leyyo/error-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.
- The hub area of the rules (`hubAreas.errorReports`) lives in `@leyyo/app-hub` of leyyo/app-mono,
  with the other areas; this repository does not depend on it (`docs/design.md`).

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs start with
`leyyo.error` in the base and `leyyo.error.sentry` (`leyyo.error.{driver}`) in a driver, like `leyyo.sms.twilio`.

- A driver is an `ErrorReportTarget` (`name`, `send`, `flush`, `close`) and a host that extends
  `ErrorReportHost`; it takes the masked `ErrorReport` as it is and never reads the call, the
  error or its params again. `send` never throws and never waits.
- A driver's SDK (when it has one: design decisions 9 and 10) is its own dependency and is loaded on the first start with `await import(...)`
  (types with `import type`), only when its key is set. The SDK is never initialized globally: no
  integrations, no handlers of the process, nothing it instruments on its own.
- A driver's keys are `ERROR_{DRIVER}_*` (`ERROR_SENTRY_DSN`), the driver's prefix under the area,
  like `BROKER_KAFKA_*`; the SDK's own names may be aliases, never for a secret.
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[error-t12] ...`, numbers from `commands/next-id.cjs error` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form. Never Vitest's `expect`.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).
- A driver is tested through its SDK with a transport of the test that keeps what would be sent;
  no test reaches the network, except a test against a real server, which runs only when its
  `<DRIVER>_*` keys are set (`testTool.envOf`) and is skipped otherwise: `@leyyo/error-elastic`
  against the `ly-apm-server` and `ly-elasticsearch` containers of leyyo/docker-compose,
  `@leyyo/error-airbrake` against `ly-errbit` (with `ly-mongo`), `@leyyo/error-exceptionless`
  against `ly-exceptionless`. The keys of each are in the README of leyyo/docker-compose's
  `test-containers`; `ly-errbit` and `ly-exceptionless` are amd64 images, so start one at a time
  and stop it after its tests.
- A suite against a real server names what it runs against with `vitestKit.useRealRun(...)` of
  `@leyyo/test`. A full run with the server keys and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`) records it in `docs/real-runs.json`; never record with a filter
  (`-t`, one file), and never write a line by hand.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of
each package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed
(`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook
(`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves
the version of a package that did not change.
