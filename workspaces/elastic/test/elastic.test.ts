import { afterEach, describe, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { strict as assert } from 'node:assert';
import {
  BaseError,
  compileHandler,
  config,
  Container,
  defineAslRules,
  defineEndpoint,
  defineHost,
  defineNamespace,
  DeveloperError,
  ErrorDef,
  provider,
  testResets,
  tracing,
  transportPolicy,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { FetchProvider } from '@leyyo/http-fetch';
import type { TestHttpRequest } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { errorReports } from '@leyyo/error';
import { ElasticConfig, ElasticHost } from '@leyyo/error-elastic';

/** The namespace of the errors of an application the tests stand in for (`velo.invoice.*`). */
const VELO_INVOICE = defineNamespace('velo.invoice');

@ErrorDef(VELO_INVOICE)
class InvoiceLockedError extends BaseError {}

const hostDef = defineHost({ fqn: 'elastic-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'elastic-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ route: string; userId: string }>('elastic-test.Call', {
  route: { type: 'leyyo.core.PlainText', attribute: 'http.route' },
  // Personal data is never an attribute, so it never reaches a report.
  userId: { type: 'leyyo.core.PlainText', pii: true },
});

@Controller()
class InvoiceController {
  @Route('/broken')
  broken(): never {
    call.setAll({ route: '/broken', userId: 'u-ada-1' });
    throw new BaseError('Mail to {{email}} failed with {{token}}', {
      email: 'ada.corvelli@example.com',
      token: 'tok-99812',
      invoiceId: 7,
      $status: 503,
    });
  }

  @Route('/locked')
  locked(): never {
    throw new InvoiceLockedError('Invoice is locked', { invoiceId: 7, $status: 409 });
  }
}

/** Runs one route of the controller as a call, through the global pipeline. */
async function invoke(member: string): Promise<void> {
  const plan = compileHandler(InvoiceController, member, {
    container: new Container({ classes: [InvoiceController] }),
  });
  const result = await plan.invoke({});
  assert.equal(result.ok, false);
}

/** How the fake APM Server answers next: its status, 202 by default. */
const answers: number[] = [];

/** A fake APM Server on a local HTTP server: it keeps the requests and answers 202. */
const server = vitestKit.useHttpServer(() => ({ status: answers.shift() ?? 202 }));

/** How many requests the server had when the test started. */
let seen = 0;

/** The requests of the running test. */
function requests(): readonly TestHttpRequest[] {
  return server().requests.slice(seen);
}

/** The lines of the NDJSON body of a request. */
function linesOf(request: TestHttpRequest | undefined): Record<string, Record<string, unknown>>[] {
  return (request?.text ?? '')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, Record<string, unknown>>);
}

/** The error of the n-th request. */
function errorOf(index: number): Record<string, unknown> {
  return linesOf(requests()[index])[1]?.['error'] ?? {};
}

let host: ElasticHost | undefined;

/** Loads the config and starts the reports to the fake APM Server. */
function open(values: Record<string, unknown> = {}): ElasticHost {
  if (provider.find(FetchProvider) === undefined) {
    FetchProvider.create().client({ timeoutMs: 5000 }).attach();
  }
  config.load({
    sources: [testTool.source({ ERROR_ELASTIC_SECRET_TOKEN: 'secret-1', ...values })],
  });
  host = new ElasticHost();
  host.open(host.optionsOf(server().url));
  return host;
}

/** Waits until the reports handed over are sent. */
async function flushed(): Promise<void> {
  assert.equal(await errorReports.target?.flush(2000), true);
}

afterEach(async () => {
  await host?.stop();
  host = undefined;
  answers.length = 0;
  seen = server().requests.length;
  provider.$testClear('http-client');
  await testResets.$testRun();
});

describe('the Elastic target', () => {
  test('[error-t30] ERROR_ELASTIC_* are read, with the aliases of the Elastic agents for the address and the environment', () => {
    config.load({
      sources: [
        testTool.source({
          ELASTIC_APM_SERVER_URL: 'https://apm.example.com:8200',
          ELASTIC_APM_ENVIRONMENT: 'staging',
          ERROR_ELASTIC_API_KEY: 'aWQ6a2V5',
        }),
      ],
    });
    testMatch.like(config.get(ElasticConfig), {
      serverUrl: 'https://apm.example.com:8200',
      environment: 'staging',
      apiKey: 'aWQ6a2V5',
      secretToken: undefined,
    });
    testMatch.same(new ElasticHost().optionsOf('https://apm.example.com:8200'), {
      serverUrl: 'https://apm.example.com:8200',
      apiKey: 'aWQ6a2V5',
      environment: 'staging',
    });
    config.load({ sources: [testTool.source({})] });
    assert.equal(new ElasticHost().optionsOf('https://apm.example.com').environment, 'development');
  });

  test('[error-t31] without a server URL nothing is sent; two credentials and a plain http address off loopback are refused', async () => {
    config.load({ sources: [testTool.source({})] });
    await new ElasticHost().start();
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
    const both = testTool.errorOf(() => {
      new ElasticHost().open({
        serverUrl: 'https://apm.example.com',
        secretToken: 's',
        apiKey: 'k',
      });
    });
    assert.ok(both instanceof DeveloperError);
    assert.equal(both.code, 'leyyo.error.elastic.two-credentials');
    assert.throws(
      () => {
        new ElasticHost().open({ serverUrl: 'http://apm.example.com:8200' });
      },
      (e: unknown) => e instanceof DeveloperError,
    );
    transportPolicy.$testReset();
  });

  test('[error-t32] in the lifecycle ERROR_ELASTIC_SERVER_URL starts the target and the stop of ErrorReportHost lets it go', async () => {
    config.load({ sources: [testTool.source({ ERROR_ELASTIC_SERVER_URL: server().url })] });
    const lifecycle = testTool.lifecycle([ElasticHost]);
    await lifecycle.start();
    assert.equal(errorReports.target?.name, 'elastic');
    await lifecycle.stop();
    assert.equal(errorReports.target, undefined);
  });
});

describe('the errors of Elastic APM', () => {
  test('[error-t33] an error answered with 5xx goes, masked, as the metadata and an error of the intake API', async () => {
    open({ DEPLOY_ENV: 'staging' });
    const span = { within: <R>(fn: () => R): R => fn(), end: () => undefined };
    tracing.use({
      start: () => span,
      inject: () => undefined,
      extract: () => undefined,
      activeIds: () => ({
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
      }),
    });
    await invoke('broken');
    await flushed();
    const [request] = requests();
    assert.equal(requests().length, 1);
    testMatch.like(request, { method: 'POST', path: '/intake/v2/events' });
    testMatch.like(request?.headers, {
      authorization: 'Bearer secret-1',
      'content-type': 'application/x-ndjson',
    });
    assert.equal(request?.headers['correlation-id'], undefined);
    for (const value of ['ada.corvelli@example.com', 'tok-99812', 'u-ada-1']) {
      assert.equal(request?.text.includes(value), false, request?.text);
    }
    const [metadata] = linesOf(request);
    testMatch.like(metadata?.['metadata'], {
      service: { environment: 'staging', agent: { name: 'leyyo' }, runtime: { name: 'node' } },
    });
    const error = errorOf(0);
    testMatch.like(error, {
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      parent_id: '00f067aa0ba902b7',
      exception: { type: 'leyyo.core.BaseError', handled: true },
      context: {
        tags: { error_status: 503, level: 'error', ctx_kind: 'http' },
        custom: {
          params: { invoiceId: 7, token: '[Redacted]' },
          call: { 'http.route': '/broken' },
        },
      },
    });
    assert.match(String(error['id']), /^[0-9a-f]{32}$/);
    assert.equal(typeof error['timestamp'], 'number');
    const exception = error['exception'] as { message: string; stacktrace?: unknown[] };
    assert.ok(exception.message.startsWith('Mail to '), exception.message);
    assert.ok(exception.message.includes('[Redacted]'), exception.message);
    assert.ok((exception.stacktrace?.length ?? 0) > 0);
    assert.equal(typeof error['culprit'], 'string');
  });

  test('[error-t34] a chosen 4xx is a warning, a developer error tagged; an API key goes as ApiKey', async () => {
    if (provider.find(FetchProvider) === undefined) {
      FetchProvider.create().client({ timeoutMs: 5000 }).attach();
    }
    config.load({
      sources: [
        testTool.source({ ERROR_INCLUDE: 'velo.invoice.*', ERROR_ELASTIC_API_KEY: 'aWQ6a2V5' }),
      ],
    });
    host = new ElasticHost();
    host.open(host.optionsOf(server().url));
    await invoke('locked');
    await flushed();
    const wiring = new DeveloperError('elastic-test.bad-wiring', 'The invoice store is not wired', {
      hint: 'h',
      fix: 'f',
    });
    assert.equal(errorReports.report(wiring, 409), true);
    await flushed();
    assert.equal(requests()[0]?.headers.authorization, 'ApiKey aWQ6a2V5');
    testMatch.like(errorOf(0), {
      exception: { type: 'velo.invoice.InvoiceLockedError' },
      context: {
        tags: { error_status: 409, level: 'warning' },
        custom: { params: { invoiceId: 7 } },
      },
    });
    testMatch.like(errorOf(1), {
      exception: { type: 'leyyo.core.DeveloperError' },
      context: { tags: { level: 'error', leyyo_developer_error: true } },
    });
  });

  test('[error-t35] a refused report is logged, never thrown; the stop sends the reports left, then nothing goes', async () => {
    open();
    answers.push(503);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), true);
    await flushed();
    errorReports.report(new BaseError('Queue is gone', { $status: 503 }));
    await host?.stop();
    host = undefined;
    assert.equal(requests().length, 2);
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
  });
});

// Runs against a real APM Server when ERROR_ELASTIC_SERVER_URL is set (with
// ERROR_ELASTIC_SECRET_TOKEN or ERROR_ELASTIC_API_KEY when it asks for one) and reads the error
// back from the Elasticsearch behind it, ERROR_ELASTIC_ELASTICSEARCH_URL (a key of the tests
// only); skipped otherwise. The ly-apm-server and ly-elasticsearch containers of
// leyyo/docker-compose give both.
const live = testTool.envOf('ERROR_ELASTIC');
const liveUrl = live['serverUrl'];
const liveSearchUrl = live['elasticsearchUrl'];

/** The documents of the APM errors whose message holds `marker`, once Elasticsearch has them. */
async function liveErrorsOf(marker: string): Promise<Record<string, unknown>[]> {
  const until = Date.now() + 30_000;
  for (;;) {
    const response = await fetch(
      `${liveSearchUrl ?? ''}/logs-apm.error-*/_search?ignore_unavailable=true`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: { match: { 'error.exception.message': marker } } }),
      },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const found = (await response.json()) as {
      hits: { hits: { _source: Record<string, unknown> }[] };
    };
    if (found.hits.hits.length > 0 || Date.now() > until) {
      return found.hits.hits.map((h) => h._source);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe.skipIf(liveUrl === undefined || liveSearchUrl === undefined)(
  'a real APM Server',
  { timeout: 60_000 },
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/error-elastic',
      target:
        'Elastic APM Server 9.1.5 with Elasticsearch 9.1.5 (docker.elastic.co/apm/apm-server:9.1.5, elasticsearch:9.1.5)',
      kind: 'container',
    });
    test('[error-t39] a reported error is taken by the APM Server and lands, masked, in Elasticsearch', async () => {
      if (provider.find(FetchProvider) === undefined) {
        FetchProvider.create().client({ timeoutMs: 10_000 }).attach();
      }
      config.load({
        sources: [
          testTool.source({
            ...Object.fromEntries(
              Object.entries(process.env).filter(([k]) => k.startsWith('ERROR_ELASTIC_')),
            ),
            DEPLOY_ENV: 'staging',
          }),
        ],
      });
      host = new ElasticHost();
      host.open(host.optionsOf(liveUrl ?? ''));
      const marker = randomUUID().replaceAll('-', '');
      const error = new BaseError('Ledger {{ledgerId}} sync failed with {{token}}', {
        ledgerId: marker,
        token: 'tok-99812',
        $status: 503,
      });
      assert.equal(errorReports.report(error, 503), true);
      await flushed();
      const [document, ...others] = await liveErrorsOf(marker);
      assert.equal(others.length, 0);
      testMatch.like(document, {
        data_stream: { type: 'logs', dataset: 'apm.error' },
        service: { environment: 'staging', language: { name: 'javascript' } },
        agent: { name: 'leyyo' },
        error: {
          exception: [{ type: 'leyyo.core.BaseError', handled: true }],
          custom: { params: { ledgerId: marker, token: '[Redacted]' } },
        },
        labels: { level: 'error' },
        numeric_labels: { error_status: 503 },
      });
      const text = JSON.stringify(document);
      assert.equal(text.includes('tok-99812'), false, text);
      assert.ok(text.includes('[Redacted]'), text);
    });
  },
);
