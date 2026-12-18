<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░███████ ░██░████░██░████░███████ ░██░████
░██    ░██░███    ░███   ░██    ░██░███
░█████████░██     ░██    ░██    ░██░██
░██       ░██     ░██    ░██    ░██░██
 ░███████ ░██     ░██     ░███████ ░██

          ░██                     ░██   ░██
          ░██                     ░██
 ░███████ ░██ ░██████  ░███████░████████░██ ░███████
░██    ░██░██      ░██░██         ░██   ░██░██    ░██
░█████████░██ ░███████ ░███████   ░██   ░██░██
░██       ░██░██   ░██       ░██  ░██   ░██░██    ░██
 ░███████ ░██ ░█████░██░███████    ░████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 errors
🟩 elastic
🟩 apm
🟩 error-tracking
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/error-elastic

Reporting the errors of a Leyyo service to Elastic APM; not the error classes, which live in
`@leyyo/core`. The Elastic target of `@leyyo/error`: the errors a service reports (every error
answered with 5xx, every developer error, the others its rules choose) go to the APM Server as APM
errors, masked, with the call's trace and context. Which errors go, the rules, the hub and the
flush at the stop are those of `@leyyo/error`.

## Setup

```ts
import { Container } from '@leyyo/core';
import { ElasticHost } from '@leyyo/error-elastic';
import { FetchProvider } from '@leyyo/http-fetch';

FetchProvider.create().attach(); // any http-client provider of @leyyo/http
const container = new Container({ classes: [ElasticHost /* , HttpServerHost, ... */] });
```

`ElasticHost` extends `ErrorReportHost`. With `ERROR_ELASTIC_SERVER_URL` set it gives
`errorReports` a target that sends every report to the intake API of the APM Server (`POST
/intake/v2/events`, NDJSON: the metadata, then the error) through `HttpClient` of `@leyyo/http`
(error-t32, error-t33); without it nothing goes (error-t31). Its stop is the one of
`ErrorReportHost`, so the reports under way are flushed once, within `ERROR_FLUSH_TIMEOUT_MS`
(error-t35).

Not the Elastic agent (`elastic-apm-node`): the agent starts itself globally and instruments the
process, the libraries and the calls; the traces are `@leyyo/app-otel`'s, and a target only sends
the masked reports. Each report is one request in the background with a signal of its own (the
call whose error it reports has ended); a report the server refuses is logged as a warning, never
thrown (error-t35).

## The errors

| Field                         | Value                                                                                                                                                             |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exception.type` / `.message` | the error's FQN / the message filled with the masked params                                                                                                       |
| `exception.stacktrace`        | the frames of the stack (`stackFrames` of `@leyyo/error`), Node.js's and the dependencies' as `library_frame`                                                     |
| `culprit`                     | the first frame of the service's own code                                                                                                                         |
| `trace_id` / `parent_id`      | the call's trace and span, so the error opens next to its spans                                                                                                   |
| `context.tags`                | `error_status`, `level` (`error` for a 5xx or a developer error, `warning` otherwise), `correlation_id`, `ctx_kind`, `leyyo_developer_error`, `leyyo_answered_as` |
| `context.custom`              | `params` (masked), `items` of a `MultipleError`, `call` (the call fields)                                                                                         |
| metadata `service`            | the service's name (characters Elastic does not take become `_`), version and environment; `node.configured_name` is the pod                                      |

## Settings

| Key                             | Default      | Meaning                                                                                                   |
| ------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------- |
| `ERROR_ELASTIC_SERVER_URL`      |              | the address of the APM Server; `ELASTIC_APM_SERVER_URL` is its alias; without it nothing goes (error-t30) |
| `ERROR_ELASTIC_SECRET_TOKEN`    |              | the secret token, sent as `Authorization: Bearer ...`; a secret                                           |
| `ERROR_ELASTIC_API_KEY`         |              | an API key, sent as `Authorization: ApiKey ...`; a secret; not together with the secret token (error-t31) |
| `ERROR_ELASTIC_ENVIRONMENT`     | `DEPLOY_ENV` | the environment of the errors; `ELASTIC_APM_ENVIRONMENT` is its alias                                     |
| `ERROR_ELASTIC_INSECURE_REASON` |              | the exception from the transport policy for a plain `http://` address off loopback                        |

The secrets have no alias, as `@leyyo/core` refuses one for a secret. A plain `http://` address
off loopback is refused at start (`leyyo.core.transport.refused`, error-t31).

## Tests

A fake APM Server on a local HTTP server (`vitestKit.useHttpServer` of `@leyyo/test`) keeps the
requests and answers `202`; the fetch provider of `@leyyo/http-fetch` reaches it.

One test runs against a real APM Server when `ERROR_ELASTIC_SERVER_URL` and
`ERROR_ELASTIC_ELASTICSEARCH_URL` (a key of the tests only) are set, and is skipped otherwise: it
reports an error and reads it back from the `logs-apm.error-*` data stream of the Elasticsearch
behind the server, masked (error-t39). The `ly-apm-server` and `ly-elasticsearch` containers of
leyyo/docker-compose give both:

```bash
docker compose -f test-containers/compose.yaml --profile elasticsearch --profile apm-server up -d
```

```dotenv
ERROR_ELASTIC_SERVER_URL=http://127.0.0.1:38200
ERROR_ELASTIC_SECRET_TOKEN=Foobar123!!
ERROR_ELASTIC_ELASTICSEARCH_URL=http://127.0.0.1:39201
```

The APM Server turns the tags into `labels` (texts) and `numeric_labels` (numbers, such as
`error_status`), and `context.custom` into `error.custom`.
