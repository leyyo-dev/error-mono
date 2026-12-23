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
  logger,
  testResets,
  tracing,
  transportPolicy,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import type { TestHttpRequest } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { errorReports } from '@leyyo/error';
import { ExceptionlessConfig, ExceptionlessHost } from '@leyyo/error-exceptionless';

/** The namespace of the errors of an application the tests stand in for (`velo.invoice.*`). */
const VELO_INVOICE = defineNamespace('velo.invoice');

@ErrorDef(VELO_INVOICE)
class InvoiceLockedError extends BaseError {}

const hostDef = defineHost({ fqn: 'exceptionless-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'exceptionless-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ route: string; userId: string }>('exceptionless-test.Call', {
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

/** How the fake server answers the next batch: its status, 202 by default. */
const answers: number[] = [];

/** A fake Exceptionless server on a local HTTP server: it keeps the requests and takes the batches. */
const server = vitestKit.useHttpServer((request) =>
  request.path === '/api/v2/events'
    ? { status: answers.shift() ?? 202, headers: { 'x-exceptionless-configversion': '0' } }
    : { status: 304 },
);

/** How many requests the server had when the test started. */
let seen = 0;

/** The batches of the running test. */
function batches(): readonly TestHttpRequest[] {
  return server()
    .requests.slice(seen)
    .filter((r) => r.path === '/api/v2/events');
}

/** The events of the n-th batch. */
function eventsOf(index: number): Record<string, unknown>[] {
  return (batches()[index]?.body ?? []) as Record<string, unknown>[];
}

/** The data of an event. */
function dataOf(event: Record<string, unknown> | undefined): Record<string, unknown> {
  return (event?.['data'] ?? {}) as Record<string, unknown>;
}

let host: ExceptionlessHost | undefined;

/** Loads the config and starts the reports to the fake server. */
async function open(values: Record<string, unknown> = {}): Promise<ExceptionlessHost> {
  config.load({
    sources: [testTool.source({ ERROR_EXCEPTIONLESS_SERVER_URL: server().url, ...values })],
  });
  host = new ExceptionlessHost();
  await host.open(host.optionsOf('key-1-of-the-project'));
  return host;
}

/** Waits until the events handed over are sent. */
async function flushed(): Promise<void> {
  assert.equal(await errorReports.target?.flush(2000), true);
}

afterEach(async () => {
  await host?.stop();
  host = undefined;
  answers.length = 0;
  seen = server().requests.length;
  await testResets.$testRun();
});

describe('the Exceptionless target', () => {
  test('[error-t47] ERROR_EXCEPTIONLESS_* are read; the server is the collector and the environment DEPLOY_ENV without theirs', () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_EXCEPTIONLESS_API_KEY: 'key-1-of-the-project',
          ERROR_EXCEPTIONLESS_ENVIRONMENT: 'staging',
        }),
      ],
    });
    testMatch.like(config.get(ExceptionlessConfig), {
      apiKey: 'key-1-of-the-project',
      serverUrl: 'https://collector.exceptionless.io',
      environment: 'staging',
    });
    testMatch.same(new ExceptionlessHost().optionsOf('key-1-of-the-project'), {
      apiKey: 'key-1-of-the-project',
      serverUrl: 'https://collector.exceptionless.io',
      environment: 'staging',
    });
    config.load({
      sources: [
        testTool.source({ ERROR_EXCEPTIONLESS_SERVER_URL: 'https://exceptionless.example.com' }),
      ],
    });
    testMatch.like(new ExceptionlessHost().optionsOf('key-1-of-the-project'), {
      serverUrl: 'https://exceptionless.example.com',
      environment: 'development',
    });
  });

  test('[error-t48] without an API key nothing is sent; a key the SDK would drop and a plain http address off loopback are refused', async () => {
    config.load({ sources: [testTool.source({})] });
    await new ExceptionlessHost().start();
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
    config.load({ sources: [testTool.source({ ERROR_EXCEPTIONLESS_API_KEY: 'short' })] });
    const short = await testTool.rejectionOf(() => new ExceptionlessHost().start());
    assert.ok(short instanceof DeveloperError);
    assert.equal(short.code, 'leyyo.error.exceptionless.short-api-key');
    const plain = await testTool.rejectionOf(() =>
      new ExceptionlessHost().open({
        apiKey: 'key-1-of-the-project',
        serverUrl: 'http://exceptionless.example.com',
        environment: 'staging',
      }),
    );
    assert.ok(plain instanceof DeveloperError);
    assert.equal(errorReports.target, undefined);
    transportPolicy.$testReset();
  });

  test('[error-t49] in the lifecycle ERROR_EXCEPTIONLESS_API_KEY starts the target with no handler of the process; the stop of ErrorReportHost lets it go', async () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_EXCEPTIONLESS_SERVER_URL: server().url,
          ERROR_EXCEPTIONLESS_API_KEY: 'key-1-of-the-project',
        }),
      ],
    });
    const events = ['uncaughtException', 'unhandledRejection', 'beforeExit', 'exit'] as const;
    const before = events.map((name) => process.listenerCount(name));
    const lifecycle = testTool.lifecycle([ExceptionlessHost]);
    await lifecycle.start();
    assert.equal(errorReports.target?.name, 'exceptionless');
    testMatch.same(
      events.map((name) => process.listenerCount(name)),
      before,
    );
    await lifecycle.stop();
    assert.equal(errorReports.target, undefined);
    // Nothing was reported, so nothing was asked of the server.
    assert.equal(server().requests.length, seen);
  });
});

describe('the events of Exceptionless', () => {
  test('[error-t50] an error answered with 5xx goes, masked, as one error event of a batch', async () => {
    await open({ DEPLOY_ENV: 'staging' });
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
    const [request] = batches();
    assert.ok(request !== undefined);
    assert.equal(batches().length, 1);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer key-1-of-the-project');
    for (const value of ['ada.corvelli@example.com', 'tok-99812', 'u-ada-1']) {
      assert.equal(request.text.includes(value), false, request.text);
    }
    const [event, ...others] = eventsOf(0);
    assert.equal(others.length, 0);
    testMatch.like(event, { type: 'error', tags: ['staging'] });
    assert.ok(String(event?.['message']).startsWith('Mail to '), String(event?.['message']));
    assert.ok(String(event?.['message']).includes('[Redacted]'), String(event?.['message']));
    assert.match(String(event?.['reference_id']), /^[0-9a-f]{10}$/);
    assert.equal(Number.isNaN(Date.parse(String(event?.['date']))), false);
    const data = dataOf(event);
    testMatch.like(data, {
      '@error': { type: 'leyyo.core.BaseError' },
      '@level': 'error',
      '@environment': { runtime_version: process.version },
      error_status: 503,
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      span_id: '00f067aa0ba902b7',
      ctx_kind: 'http',
      params: { invoiceId: 7, token: '[Redacted]' },
      call: { 'http.route': '/broken' },
    });
    const frames = (data['@error'] as { stack_trace?: Record<string, unknown>[] }).stack_trace;
    const own = frames?.find((f) => f['name'] === 'broken');
    testMatch.like(own, { declaring_type: 'InvoiceController' });
    assert.equal(typeof own?.['file_name'], 'string');
    assert.equal(typeof own?.['line_number'], 'number');
  });

  test('[error-t51] a chosen 4xx is a warning, a developer error tagged', async () => {
    await open({ ERROR_INCLUDE: 'velo.invoice.*' });
    await invoke('locked');
    const wiring = new DeveloperError(
      'exceptionless-test.bad-wiring',
      'The invoice store is not wired',
      { hint: 'h', fix: 'f' },
    );
    assert.equal(errorReports.report(wiring, 409), true);
    await flushed();
    assert.equal(batches().length, 1);
    const [locked, developer] = eventsOf(0);
    testMatch.like(locked, { type: 'error', message: 'Invoice is locked', tags: ['development'] });
    testMatch.like(dataOf(locked), {
      '@error': { type: 'velo.invoice.InvoiceLockedError' },
      '@level': 'warn',
      error_status: 409,
      params: { invoiceId: 7 },
    });
    testMatch.like(developer, { tags: ['development', 'developer-error'] });
    testMatch.like(dataOf(developer), {
      '@error': { type: 'leyyo.core.DeveloperError' },
      '@level': 'error',
    });
  });

  test('[error-t52] a refused batch is logged and kept, never thrown; a flush sends every batch of the queue; the stop sends the events left, then nothing goes', async () => {
    await open({ ERROR_MAX_PER_SECOND: 0 });
    answers.push(503);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), true);
    await flushed();
    assert.equal(batches().length, 1);
    // The refused event waits in the queue of the SDK and goes with the next ones: 60 events are
    // two batches of the SDK (50 and 10).
    for (let index = 1; index < 60; index++) {
      errorReports.report(new BaseError(`Queue ${String(index)} is gone`, { $status: 503 }));
    }
    await flushed();
    testMatch.same(
      batches().map((_, index) => eventsOf(index).length),
      [1, 50, 10],
    );
    assert.equal(eventsOf(1)[0]?.['message'], 'Database is gone');
    errorReports.report(new BaseError('Cache is gone', { $status: 503 }));
    await host?.stop();
    host = undefined;
    assert.equal(batches().length, 4);
    assert.equal(eventsOf(3)[0]?.['message'], 'Cache is gone');
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
  });
});

// Runs against a real Exceptionless server when ERROR_EXCEPTIONLESS_SERVER_URL and the sign-in of
// one of its users, ERROR_EXCEPTIONLESS_USER_EMAIL and ERROR_EXCEPTIONLESS_USER_PASSWORD, are set
// (keys of the tests only); skipped otherwise. The server makes its keys and tokens itself and
// makes new ones with a new data volume, so the tests keep neither: they sign in, read the API key
// of the user's first project from the server (`liveKeyOf`) and read the event back as that user.
// ERROR_EXCEPTIONLESS_API_KEY of the machine is not read here: a stale one would be refused (401)
// and say nothing about the driver. The ly-exceptionless container of leyyo/docker-compose gives
// the three keys.
const live = testTool.envOf('ERROR_EXCEPTIONLESS');
const liveUrl = live['serverUrl'];
const liveEmail = live['userEmail'];
const livePassword = live['userPassword'];

/** A token of the user of the tests, from a sign-in. */
async function liveTokenOf(): Promise<string> {
  const response = await fetch(`${liveUrl ?? ''}/api/v2/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: liveEmail, password: livePassword }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return String(((await response.json()) as { token?: unknown }).token);
}

/**
 * The API key of the user's first project (its default client token), as the server gives it; a
 * project without one gets it by this call.
 */
async function liveKeyOf(): Promise<string> {
  const headers = { Authorization: `Bearer ${await liveTokenOf()}` };
  const projects = await fetch(`${liveUrl ?? ''}/api/v2/projects`, { headers });
  assert.equal(projects.status, 200, await projects.clone().text());
  const [project] = (await projects.json()) as { id?: unknown }[];
  assert.ok(project !== undefined, 'the user of the tests has no project: run the once-step');
  const key = await fetch(`${liveUrl ?? ''}/api/v2/projects/${String(project.id)}/tokens/default`, {
    headers,
  });
  assert.equal(key.status, 200, await key.clone().text());
  return String(((await key.json()) as { id?: unknown }).id);
}

/**
 * The events of the server whose message holds `marker`, once it has them; with `waitMs` it
 * stops asking after that time.
 */
async function liveEventsOf(marker: string, waitMs = 30_000): Promise<Record<string, unknown>[]> {
  const token = await liveTokenOf();
  const until = Date.now() + waitMs;
  for (;;) {
    const response = await fetch(
      `${liveUrl ?? ''}/api/v2/events?mode=full&filter=${encodeURIComponent(`message:${marker}`)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(response.status, 200, await response.clone().text());
    const found = (await response.json()) as Record<string, unknown>[];
    if (found.length > 0 || Date.now() > until) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe.skipIf(liveUrl === undefined || liveEmail === undefined || livePassword === undefined)(
  'a real Exceptionless server',
  { timeout: 60_000 },
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/error-exceptionless',
      target: 'Exceptionless (exceptionless/app:latest)',
      kind: 'container',
    });
    test('[error-t53] a reported error is taken by the server and shows, masked, as an error event', async () => {
      const key = await liveKeyOf();
      config.load({
        sources: [
          testTool.source({
            ...Object.fromEntries(
              Object.entries(process.env).filter(([k]) => k.startsWith('ERROR_EXCEPTIONLESS_')),
            ),
            ERROR_EXCEPTIONLESS_API_KEY: key,
            DEPLOY_ENV: 'staging',
          }),
        ],
      });
      host = new ExceptionlessHost();
      await host.open(host.optionsOf(key));
      const lines = logger.$testCapture();
      const marker = randomUUID().replaceAll('-', '');
      const error = new BaseError('Ledger {{ledgerId}} sync failed with {{token}}', {
        ledgerId: marker,
        token: 'tok-99812',
        $status: 503,
      });
      assert.equal(errorReports.report(error, 503), true);
      await flushed();
      // Refused (a key the server does not know) is told apart from taken and not yet indexed.
      testMatch.same(
        lines.filter((l) => l.message === 'error reports were not taken by Exceptionless'),
        [],
      );
      const [event, ...others] = await liveEventsOf(marker);
      assert.equal(others.length, 0);
      testMatch.like(event, {
        type: 'error',
        tags: ['staging'],
        data: {
          '@error': { type: 'leyyo.core.BaseError' },
          '@level': 'error',
          error_status: 503,
          params: { ledgerId: marker, token: '[Redacted]' },
        },
      });
      const text = JSON.stringify(event);
      assert.equal(text.includes('tok-99812'), false, text);
      assert.ok(text.includes('[Redacted]'), text);
    });

    test('[error-t58] a key the server does not know is refused by it (401): logged, never thrown, and no event shows', async () => {
      config.load({
        sources: [testTool.source({ ERROR_EXCEPTIONLESS_SERVER_URL: liveUrl })],
      });
      host = new ExceptionlessHost();
      await host.open(host.optionsOf(`unknown-${randomUUID()}`));
      const lines = logger.$testCapture();
      const marker = randomUUID().replaceAll('-', '');
      const error = new BaseError('Ledger {{ledgerId}} sync failed', {
        ledgerId: marker,
        $status: 503,
      });
      assert.equal(errorReports.report(error, 503), true);
      await flushed();
      const warning = lines.find(
        (l) => l.message === 'error reports were not taken by Exceptionless',
      );
      testMatch.like(warning?.fields, { status: 401, count: 1 });
      testMatch.same(await liveEventsOf(marker, 3000), []);
    });
  },
);
