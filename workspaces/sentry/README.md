<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░██░████░███████ ░██░████
░██    ░██░███    ░███   ░██    ░██░███
░█████████░██     ░██    ░██    ░██░██
░██       ░██     ░██    ░██    ░██░██
 ░███████ ░██     ░██     ░███████ ░██

                                ░██
                                ░██
 ░███████  ░███████ ░████████░████████░██░████░██    ░██
░██       ░██    ░██░██    ░██  ░██   ░███    ░██    ░██
 ░███████ ░█████████░██    ░██  ░██   ░██     ░██    ░██
       ░██░██       ░██    ░██  ░██   ░██     ░██   ░███
 ░███████  ░███████ ░██    ░██   ░████░██      ░█████░██
                                                     ░██
                                               ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sentry
🟩 errors
🟩 error-tracking
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/error-sentry

Reporting the errors of a Leyyo service to Sentry, an outside error tracker; not the error classes,
which live in `@leyyo/core`. The Sentry target of `@leyyo/error`: the errors a service reports (every error answered
with 5xx, every developer error, the others its rules choose) go to Sentry as events, masked, with
the call's context and the release. Which errors go, the rules, the hub and the flush at the stop
are those of `@leyyo/error`.

## Setup

```ts
import { Container } from '@leyyo/core';
import { SentryHost } from '@leyyo/error-sentry';

const container = new Container({ classes: [SentryHost /* , HttpServerHost, ... */] });
```

`SentryHost` extends `ErrorReportHost`. With `ERROR_SENTRY_DSN` set it loads `@sentry/node` at the
bootstrap stage (`await import`; without a DSN it is not loaded, error-t21), makes a client of its
own and gives it to `errorReports` as the target; its stop is the one of `ErrorReportHost`, so the
events are flushed once, within `ERROR_FLUSH_TIMEOUT_MS` (error-t25, error-t22).

The client is made without integrations and without a global `Sentry.init`: it instruments no
library, leaves the traces of `@leyyo/app-otel` and the process's handlers to them, and adds no
request, header, cookie or user of its own; what goes is the masked report (error-t23).

## The events

| Field                      | Value                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| exception `type` / `value` | the error's FQN / the message filled with the masked params                                         |
| exception `stacktrace`     | the frames of the stack                                                                             |
| `level`                    | `error` for a 5xx or a developer error, `warning` for a chosen other one (error-t24)                |
| tags                       | `error.status`, `correlation_id`, `ctx.kind`, `leyyo.service`, `leyyo.pod`, `leyyo.developer_error` |
| extra                      | `params` (masked), `items` of a `MultipleError`                                                     |
| contexts                   | `trace` (the call's trace and span), `call` (the call fields)                                       |
| `release` / `environment`  | `ERROR_SENTRY_RELEASE` / `ERROR_SENTRY_ENVIRONMENT`                                                 |

## Settings

| Key                            | Default                   | Meaning                                                                                               |
| ------------------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `ERROR_SENTRY_DSN`             |                           | the project's DSN; a secret; without it nothing goes and the SDK is not loaded (error-t21)            |
| `ERROR_SENTRY_ENVIRONMENT`     | `DEPLOY_ENV`              | the environment of the events; `SENTRY_ENVIRONMENT` is its alias (error-t20)                          |
| `ERROR_SENTRY_RELEASE`         | `{serviceName}@{version}` | the release of the events; `SENTRY_RELEASE` is its alias                                              |
| `ERROR_SENTRY_INSECURE_REASON` |                           | the exception from the transport policy for a plain `http://` DSN off loopback (a self-hosted Sentry) |

The keys are the driver's prefix under the area of the error reports (`ERROR_SENTRY_*`, like
`BROKER_KAFKA_*`). The environment and the release also take the names the Sentry SDKs read (error-t20); the
DSN has no alias, as `@leyyo/core` refuses one for a secret: set `ERROR_SENTRY_DSN`.

A plain `http://` DSN off loopback is refused at start (`leyyo.core.transport.refused`): the DSN
carries the project's key (error-t21). The flush at the stop takes `ERROR_FLUSH_TIMEOUT_MS`
of `@leyyo/error`.

## Tests

`await new SentryHost().open({ ...host.optionsOf(dsn), transport })` starts the reports with a
transport of the test (`createTransport` of `@sentry/node` keeping the envelopes);
`await host.stop()` and `testResets.$testRun()` of `@leyyo/core` end them.
