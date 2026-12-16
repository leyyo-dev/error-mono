import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BaseError,
  compileHandler,
  config,
  Container,
  defineAslRules,
  defineNamespace,
  defineEndpoint,
  defineHost,
  DeveloperError,
  ErrorDef,
  testResets,
  tracing,
  transportPolicy,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { createTransport, type NodeOptions } from '@sentry/node';
import { errorReports } from '@leyyo/error';
import { SentryConfig, SentryHost } from '@leyyo/error-sentry';

/** The namespace of the errors of an application the tests stand in for (`velo.invoice.*`). */
const VELO_INVOICE = defineNamespace('velo.invoice');

@ErrorDef(VELO_INVOICE)
class InvoiceLockedError extends BaseError {}

const hostDef = defineHost({ fqn: 'sentry-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'sentry-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ route: string; userId: string }>('sentry-test.Call', {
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

/** The events of Sentry that the fake transport got, from their envelopes. */
const events: Record<string, unknown>[] = [];

/** A transport of the SDK that keeps the envelopes instead of sending them. */
const fakeTransport: NodeOptions['transport'] = (options) =>
  createTransport(options, (request) => {
    const body =
      typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body);
    const lines = body.split('\n');
    const type = (JSON.parse(lines[1] ?? '{}') as { type?: string }).type;
    if (type === 'event') {
      events.push(JSON.parse(lines[2] ?? '{}') as Record<string, unknown>);
    }
    return Promise.resolve({ statusCode: 200 });
  });

let host: SentryHost | undefined;

/** Loads the config and starts the reports to Sentry with the fake transport. */
async function open(values: Record<string, unknown> = {}): Promise<SentryHost> {
  config.load({ sources: [testTool.source(values)] });
  host = new SentryHost();
  await host.open({
    ...host.optionsOf('https://key1@o1.ingest.sentry.io/42'),
    transport: fakeTransport,
  });
  return host;
}

/** Waits until the events handed over are sent. */
async function flushed(): Promise<void> {
  assert.equal(await errorReports.target?.flush(2000), true);
}

/** The exception of an event. */
function exceptionOf(event: Record<string, unknown> | undefined): Record<string, unknown> {
  const values = (event?.['exception'] as { values?: Record<string, unknown>[] } | undefined)
    ?.values;
  return values?.[0] ?? {};
}

afterEach(async () => {
  await host?.stop();
  host = undefined;
  events.length = 0;
  await testResets.$testRun();
});

describe('the Sentry target', () => {
  test('[error-t20] ERROR_SENTRY_* are read, with their defaults; the release and the environment of the events', () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_SENTRY_DSN: 'https://key1@o1.ingest.sentry.io/42',
          ERROR_SENTRY_RELEASE: 'invoices@9.9.9',
        }),
      ],
    });
    testMatch.like(config.get(SentryConfig), {
      dsn: 'https://key1@o1.ingest.sentry.io/42',
      environment: undefined,
      release: 'invoices@9.9.9',
    });
    const options = new SentryHost().optionsOf('https://key1@o1.ingest.sentry.io/42');
    assert.equal(options.release, 'invoices@9.9.9');
    assert.equal(options.environment, 'development');
    // The names the Sentry SDKs read are aliases; the key of the area wins.
    config.load({
      sources: [
        testTool.source({ SENTRY_ENVIRONMENT: 'staging', SENTRY_RELEASE: 'invoices@1.0.0' }),
      ],
    });
    testMatch.like(config.get(SentryConfig), { environment: 'staging', release: 'invoices@1.0.0' });
    config.load({
      sources: [
        testTool.source({
          SENTRY_RELEASE: 'invoices@1.0.0',
          ERROR_SENTRY_RELEASE: 'invoices@2.0.0',
        }),
      ],
    });
    assert.equal(config.get(SentryConfig).release, 'invoices@2.0.0');
  });

  test('[error-t21] without ERROR_SENTRY_DSN the start sends nothing; a plain http DSN off loopback is refused', async () => {
    config.load({ sources: [testTool.source({})] });
    await new SentryHost().start();
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
    await assert.rejects(
      new SentryHost().open({ dsn: 'http://key1@sentry.example.com/42', environment: 'test' }),
      (e: unknown) => e instanceof DeveloperError && e.message.length > 0,
    );
    transportPolicy.$testReset();
  });

  test('[error-t22] in the lifecycle ERROR_SENTRY_DSN starts the target and the stop of ErrorReportHost lets it go', async () => {
    config.load({
      sources: [testTool.source({ ERROR_SENTRY_DSN: 'https://key1@o1.ingest.sentry.io/42' })],
    });
    const lifecycle = testTool.lifecycle([SentryHost]);
    await lifecycle.start();
    assert.equal(errorReports.target?.name, 'sentry');
    await lifecycle.stop();
    assert.equal(errorReports.target, undefined);
  });
});

describe('the events of Sentry', () => {
  test('[error-t23] an error answered with 5xx goes, masked, with the call context and the release', async () => {
    await open({ DEPLOY_ENV: 'staging', ERROR_SENTRY_RELEASE: 'invoices@1.2.3' });
    // A tracer stands in for @leyyo/app-otel: the event names the trace of the call.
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
    assert.equal(events.length, 1);
    const [event] = events;
    const written = JSON.stringify(event);
    for (const value of ['ada.corvelli@example.com', 'tok-99812', 'u-ada-1']) {
      assert.equal(written.includes(value), false, written);
    }
    testMatch.like(event?.['contexts'], {
      trace: { trace_id: '4bf92f3577b34da6a3ce929d0e0e4736', span_id: '00f067aa0ba902b7' },
      call: { 'http.route': '/broken' },
    });
    testMatch.like(exceptionOf(event), {
      type: 'leyyo.core.BaseError',
      mechanism: { type: 'leyyo', handled: true },
    });
    const message = exceptionOf(event)['value'] as string;
    assert.ok(message.startsWith('Mail to '), message);
    assert.ok(message.includes('[Redacted]'), message);
    testMatch.like(event, {
      level: 'error',
      release: 'invoices@1.2.3',
      environment: 'staging',
      extra: { params: { invoiceId: 7, token: '[Redacted]' } },
      tags: { 'error.status': 503, 'ctx.kind': 'http' },
    });
    const tags = event?.['tags'] as Record<string, unknown>;
    assert.equal(typeof tags['correlation_id'], 'string');
    const frames = (exceptionOf(event)['stacktrace'] as { frames?: unknown[] } | undefined)?.frames;
    assert.ok((frames?.length ?? 0) > 0);
  });

  test('[error-t24] a chosen 4xx is a warning event; a developer error an error event, tagged', async () => {
    await open({ ERROR_INCLUDE: 'velo.invoice.*' });
    await invoke('locked');
    const wiring = new DeveloperError('sentry-test.bad-wiring', 'The invoice store is not wired', {
      hint: 'h',
      fix: 'f',
    });
    assert.equal(errorReports.report(wiring, 409), true);
    await flushed();
    testMatch.like(events, [
      { level: 'warning', tags: { 'error.status': 409 }, extra: { params: { invoiceId: 7 } } },
      { level: 'error', tags: { 'error.status': 409, 'leyyo.developer_error': true } },
    ]);
    assert.equal(exceptionOf(events[0])['type'], 'velo.invoice.InvoiceLockedError');
    assert.equal(exceptionOf(events[1])['type'], 'leyyo.core.DeveloperError');
    assert.equal(
      (events[0]?.['tags'] as Record<string, unknown>)['leyyo.developer_error'],
      undefined,
    );
  });

  test('[error-t25] the stop sends the events left, then nothing goes', async () => {
    await open();
    errorReports.report(new BaseError('Database is gone', { $status: 503 }));
    await host?.stop();
    host = undefined;
    assert.equal(events.length, 1);
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
  });
});
