<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░██░████░███████ ░██░████
░██    ░██░███    ░███   ░██    ░██░███
░█████████░██     ░██    ░██    ░██░██
░██       ░██     ░██    ░██    ░██░██
 ░███████ ░██     ░██     ░███████ ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Adapters that mask selected application errors and report them to error trackers._

🟩 leyyo
🟩 monorepo
🟩 errors
🟩 error-tracking

🟦 typescript

🟥 x-monorepo

# @leyyo/error-mono

Error reporting of the Leyyo platform for Node.js: chosen errors of the calls go, masked, to an outside error tracker (Sentry first) or an error server of your own

This repository reports errors to outside trackers. The error classes (`BaseError`,
`DeveloperError`, the HTTP errors) are not here: they live in `@leyyo/core`.

Workspaces (each versions on its own):

| Workspace                                                                                   | Package                                                                                  | What it has                                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/error-mono/tree/main/workspaces/base)                   | [`@leyyo/error`](https://www.npmjs.com/package/@leyyo/error)                             | `errorReports`: every 5xx and developer error, others chosen by FQN (also over the hub), masked, with the call context; `ErrorReportTarget`, `ErrorReportHost` |
| [sentry](https://github.com/leyyo-dev/error-mono/tree/main/workspaces/sentry)               | [`@leyyo/error-sentry`](https://www.npmjs.com/package/@leyyo/error-sentry)               | `SentryHost`, `SentryTarget`: the reports as Sentry events, `@sentry/node` loaded on first use                                                                 |
| [elastic](https://github.com/leyyo-dev/error-mono/tree/main/workspaces/elastic)             | [`@leyyo/error-elastic`](https://www.npmjs.com/package/@leyyo/error-elastic)             | `ElasticHost`, `ElasticTarget`: the reports as Elastic APM errors, through the intake API of the APM Server                                                    |
| [airbrake](https://github.com/leyyo-dev/error-mono/tree/main/workspaces/airbrake)           | [`@leyyo/error-airbrake`](https://www.npmjs.com/package/@leyyo/error-airbrake)           | `AirbrakeHost`, `AirbrakeTarget`: the reports as notices of Airbrake or a self-hosted Errbit, through the notice API                                           |
| [exceptionless](https://github.com/leyyo-dev/error-mono/tree/main/workspaces/exceptionless) | [`@leyyo/error-exceptionless`](https://www.npmjs.com/package/@leyyo/error-exceptionless) | `ExceptionlessHost`, `ExceptionlessTarget`: the reports as error events of Exceptionless or a self-hosted server, `@exceptionless/node` loaded on first use    |

The decisions are in `docs/design.md`; the next drivers and the open work are in `docs/todo.md` of
leyyo/common-mono (`error-*`).

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
