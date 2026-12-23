# Design

Error reporting of the Leyyo platform: the errors of the calls a service answers go, masked and
with the call's context, to an outside error tracker (Sentry first) or to an error server of the
platform. Not the error classes: those are in `@leyyo/core`. Decided 2026-12-16.

## Packages

| Folder                     | Package                      | What it has                                                                                                   |
| -------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `workspaces/base`          | `@leyyo/error`               | `errorReports`, `ErrorReportTarget`, `ErrorReportHost`                                                        |
| `workspaces/sentry`        | `@leyyo/error-sentry`        | `SentryTarget`, `SentryHost`, `SentryConfig` (`@sentry/node`, lazy)                                           |
| `workspaces/elastic`       | `@leyyo/error-elastic`       | `ElasticTarget`, `ElasticHost`, `ElasticConfig` (the intake API over `@leyyo/http`)                           |
| `workspaces/airbrake`      | `@leyyo/error-airbrake`      | `AirbrakeTarget`, `AirbrakeHost`, `AirbrakeConfig` (the notice API over `@leyyo/http`; Errbit takes the same) |
| `workspaces/exceptionless` | `@leyyo/error-exceptionless` | `ExceptionlessTarget`, `ExceptionlessHost`, `ExceptionlessConfig` (`@exceptionless/node`, lazy)               |

The next drivers (Rollbar, Bugsnag, Honeybadger, Raygun, AppSignal, Azure Application Insights,
Google Cloud Error Reporting) are `error-1` to `error-9` of `docs/todo.md` in leyyo/common-mono;
each waits for an account.

## Decisions

1. **A repository of its own.** There are many error trackers, each with its own SDK and its own
   keys; like the e-mail and SMS senders they are drivers on one base, in a monorepo of their own,
   so an application installs only the driver it uses and leyyo/app-mono carries no tracker SDK.
   The packages first lived in leyyo/app-mono as `@leyyo/app-error-reports` and `@leyyo/app-sentry`
   and moved here before their first release, without re-exports left behind.
2. **The hub area stays in `@leyyo/app-hub`.** The channel `error-reports.rules-changed` and the
   rules asked at start (`error-reports.rules`) are an area of the hub like the logger levels,
   the watched errors and the config values: one place for the hub's channels, their signing
   keys, the audit and `HUB_*` keys. The area knows only a `setRules(rules, change)` target
   (`ErrorReportRulesTarget`), so `@leyyo/app-hub` does not depend on this repository and this
   repository does not depend on the hub; the application joins them with
   `hubAreas.errorReports(errorReports)`.
3. **Mandatory errors.** Every error a call is answered with 5xx and every developer error (or one
   that wraps it) is reported, whatever the rules say: those are faults of the service, not of its
   callers, and a rule that silences them would hide outages. There is no key to switch it off.
4. **The other errors by FQN.** A 4xx is reported only when the rules choose its name:
   `ERROR_INCLUDE` / `ERROR_EXCLUDE`, or the lists of the hub, which replace them until the next
   change (a change without lists goes back to the configured ones). A name is an FQN, a prefix
   ending with `.*`, or `*`; the most specific one decides (the name itself, the longest prefix,
   then `*`), as for the logger levels (one matcher for both: `nameMatcher` of `@leyyo/core`), and
   an exclusion wins a tie.
5. **A replaceable target.** `ErrorReportTarget` (`name`, `send`, `flush`, `close`) takes a masked
   `ErrorReport`: the FQN, the message filled with the masked params, the params masked as a log
   line masks them, the frames of the stack, the status, the call's context (correlation id,
   trace and span, the call fields under their OpenTelemetry names) and the service, version, pod
   and environment. Sentry is the first target; an error server of the platform implements the
   same interface and gets the same reports, with no change to the services.
6. **Where errors are taken.** `errorReports` is a listener of `errorReportHook` of `@leyyo/core`
   (common-1961, 2026-12-16), which hands over every error that ends a handler call wherever it
   was thrown (an enricher, a check, the input pipeline, any app-wide interceptor, the handler, a
   failing `complete`), an uncaught exception, an unhandled rejection and a failed start. It
   replaced the app-wide interceptor `ErrorReportCapture`, which saw only what ran inside it; the
   hook takes many listeners, unlike the single-listener seams of the core (the error watcher of
   the hub, the developer to-dos, the tracer), which stay with their packages. An error a mapper
   changed is reported as thrown, with the status of the answer and the answered error's FQN
   (`answeredAs`): the thrown error's class and stack say what went wrong, the status says whose
   fault it was.
7. **Bounded.** One error goes once (also when an error made from it ends the call); a pod sends at
   most `ERROR_MAX_PER_SECOND` reports a second and counts the dropped ones in one warning; the
   stop flushes once, within `ERROR_FLUSH_TIMEOUT_MS` and the hook's own time; before the process
   ends on a fatal error the core waits for the target's `flush` beside the log writer's.
8. **Keys.** The prefix is the area, `ERROR` (`ERROR_INCLUDE`, `ERROR_EXCLUDE`,
   `ERROR_MAX_PER_SECOND`, `ERROR_FLUSH_TIMEOUT_MS`); a driver adds its name, `ERROR_SENTRY_*`,
   like `BROKER_KAFKA_*`. The SDK's own names may be aliases (`SENTRY_ENVIRONMENT`,
   `SENTRY_RELEASE`), never for a secret: the DSN is `ERROR_SENTRY_DSN` only. `ERRORS_*` of
   `@leyyo/core` is another section (the error texts and stacks), not this one.
9. **The SDK stays small.** `@sentry/node` is a dependency of the Sentry driver only and is loaded
   with `await import` on the first start with a DSN. The client is made without integrations and
   without a global `Sentry.init`: it instruments no library and adds no process handlers.
10. **A tracker without a fitting SDK goes over its HTTP API** (error-7, 2026-12-18). An SDK that
    starts itself globally (`elastic-apm-node` instruments the process, the libraries and the
    calls) is not used; the driver sends the masked report to the tracker's API through
    `HttpClient` of `@leyyo/http` (a peer dependency; the application attaches the provider), its
    credentials in a `signer`, since they are the tracker's own scheme and not a token of the
    platform. Each request has a signal of its own: without one `HttpClient` takes the signal of
    the call it is made in, and the call whose error is reported has ended, so the request would
    be canceled. The frames of the stack come from `stackFrames` of `@leyyo/error`, shared by such
    drivers.
11. **Airbrake goes over its notice API** (error-4, 2026-12-23), by decision 10: every `Notifier`
    of `@airbrake/node` adds handlers of the process (`uncaughtException` and
    `unhandledRejection`, which end the process, and `beforeExit`) and asks Airbrake for a remote
    config, with no option to leave them out. The driver posts one notice a report to
    `/api/v3/projects/{id}/notices`, the project key in the `Authorization` header and never in the
    address; a self-hosted Errbit takes the same API (`ERROR_AIRBRAKE_HOST`).
12. **Exceptionless goes through its SDK, without the Node.js plugins** (error-10, 2026-12-23), by
    decision 9: the driver makes a plain `ExceptionlessClient` of `@exceptionless/node` instead of
    starting the `Exceptionless` instance, whose plugins add handlers of the process, read the
    machine, the modules and the requests and write a `.exceptionless` folder. The event is built
    from the masked report. The SDK batches (50 events, every 10 seconds) and waits by itself
    after a refusal; a flush sends the queue at once, batch after batch. Its duplicate check is
    off (it holds a repeated error back for 30 seconds, which a flush could not send), and its
    requests get a time limit, which the SDK lacks.
13. **Both were tried on real servers** (error-56, 2026-12-23): `ly-errbit` (Errbit on Rails 8.1)
    and `ly-exceptionless` (Exceptionless 8.10.3) of leyyo/docker-compose. Neither driver had to
    change. Errbit takes the project key from `Authorization: Bearer ...` (it also reads
    `X-Airbrake-Token` and `?key=`; the header keeps the key out of the address and the access
    logs, decision 11), answers `201` and keeps the notice as sent; an unknown key is `422`.
    Exceptionless answers a taken batch with `202` and an unknown key with `401`, after which the
    SDK drops its queue and waits. What was wrong were the read-back calls of the tests: Errbit
    takes a user's token as the `auth_token` parameter, not as an `X-Auth-Token` header, and the
    Exceptionless test now signs in (`/api/v2/auth/login`) instead of asking for a stored token.
14. **The Exceptionless tests keep no key of the server** (error-68, 2026-12-23; decided by
    Claude). The first recording run failed in error-t53: no event within 30 seconds. The event was
    refused, not late: the server answered the batch with `401`, because
    `ERROR_EXCEPTIONLESS_API_KEY` of the run was the placeholder text of the catalog's Env block
    (59 characters; the server's keys have 40), not a key. With the project's key the same test
    saw its event in under a second, on the Unlimited plan of a self-hosted server (no event
    limit), so neither the driver nor the server's queue had a part in it. A key the server makes
    itself, and makes anew with a new data volume, cannot stand in a catalog, as its tokens
    cannot (decision 13): the tests now need only the server's address and the user's sign-in,
    read the API key of the user's first project from the server
    (`GET /api/v2/projects/{id}/tokens/default`) and do not read `ERROR_EXCEPTIONLESS_API_KEY`.
    error-t53 also asserts that no batch was refused before it waits for the event, so a refusal
    fails at once with its status instead of looking like a slow index. The driver is unchanged:
    a refused batch is logged with its status and never thrown (error-t58).
