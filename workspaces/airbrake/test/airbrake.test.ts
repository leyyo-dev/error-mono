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
import { AirbrakeConfig, AirbrakeHost } from '@leyyo/error-airbrake';

/** The namespace of the errors of an application the tests stand in for (`velo.invoice.*`). */
const VELO_INVOICE = defineNamespace('velo.invoice');

@ErrorDef(VELO_INVOICE)
class InvoiceLockedError extends BaseError {}

const hostDef = defineHost({ fqn: 'airbrake-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'airbrake-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ route: string; userId: string }>('airbrake-test.Call', {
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

/** How the fake notice API answers next: its status, 201 by default. */
const answers: number[] = [];

/** A fake notice API on a local HTTP server: it keeps the requests and answers 201 with an id. */
const server = vitestKit.useHttpServer(() => ({
  status: answers.shift() ?? 201,
  body: { id: '1', url: 'http://127.0.0.1/locate/1' },
}));

/** How many requests the server had when the test started. */
let seen = 0;

/** The requests of the running test. */
function requests(): readonly TestHttpRequest[] {
  return server().requests.slice(seen);
}

/** The notice of the n-th request. */
function noticeOf(index: number): Record<string, unknown> {
  return requests()[index]?.body as Record<string, unknown>;
}

let host: AirbrakeHost | undefined;

/** Loads the config and starts the reports to the fake notice API. */
function open(values: Record<string, unknown> = {}): AirbrakeHost {
  if (provider.find(FetchProvider) === undefined) {
    FetchProvider.create().client({ timeoutMs: 5000 }).attach();
  }
  config.load({
    sources: [
      testTool.source({
        ERROR_AIRBRAKE_HOST: server().url,
        ERROR_AIRBRAKE_PROJECT_ID: '42',
        ...values,
      }),
    ],
  });
  host = new AirbrakeHost();
  host.open(host.optionsOf('key-1'));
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

describe('the Airbrake target', () => {
  test("[error-t40] ERROR_AIRBRAKE_* are read; the host is Airbrake's own and the environment DEPLOY_ENV without theirs", () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_AIRBRAKE_PROJECT_ID: '42',
          ERROR_AIRBRAKE_PROJECT_KEY: 'key-1',
          ERROR_AIRBRAKE_ENVIRONMENT: 'staging',
        }),
      ],
    });
    testMatch.like(config.get(AirbrakeConfig), {
      host: 'https://api.airbrake.io',
      projectId: '42',
      projectKey: 'key-1',
      environment: 'staging',
    });
    testMatch.same(new AirbrakeHost().optionsOf('key-1'), {
      host: 'https://api.airbrake.io',
      projectId: '42',
      projectKey: 'key-1',
      environment: 'staging',
    });
    config.load({
      sources: [testTool.source({ ERROR_AIRBRAKE_HOST: 'https://errbit.example.com' })],
    });
    testMatch.like(new AirbrakeHost().optionsOf('key-1'), {
      host: 'https://errbit.example.com',
      environment: 'development',
    });
  });

  test('[error-t41] without a project key nothing is sent; a key without a project id and a plain http host off loopback are refused', async () => {
    config.load({ sources: [testTool.source({ ERROR_AIRBRAKE_PROJECT_ID: '42' })] });
    await new AirbrakeHost().start();
    assert.equal(errorReports.target, undefined);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), false);
    config.load({ sources: [testTool.source({ ERROR_AIRBRAKE_PROJECT_KEY: 'key-1' })] });
    const noId = testTool.errorOf(() => new AirbrakeHost().start());
    assert.ok(noId instanceof DeveloperError);
    assert.equal(noId.code, 'leyyo.error.airbrake.no-project-id');
    assert.throws(
      () => {
        new AirbrakeHost().open({
          host: 'http://errbit.example.com',
          projectId: '1',
          projectKey: 'key-1',
        });
      },
      (e: unknown) => e instanceof DeveloperError,
    );
    transportPolicy.$testReset();
  });

  test('[error-t42] in the lifecycle ERROR_AIRBRAKE_PROJECT_KEY starts the target and the stop of ErrorReportHost lets it go', async () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_AIRBRAKE_HOST: server().url,
          ERROR_AIRBRAKE_PROJECT_ID: '42',
          ERROR_AIRBRAKE_PROJECT_KEY: 'key-1',
        }),
      ],
    });
    const lifecycle = testTool.lifecycle([AirbrakeHost]);
    await lifecycle.start();
    assert.equal(errorReports.target?.name, 'airbrake');
    await lifecycle.stop();
    assert.equal(errorReports.target, undefined);
  });
});

describe('the notices of Airbrake', () => {
  test('[error-t43] an error answered with 5xx goes, masked, as one notice of the notice API', async () => {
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
    assert.ok(request !== undefined);
    assert.equal(requests().length, 1);
    testMatch.like(request, { method: 'POST', path: '/api/v3/projects/42/notices' });
    assert.equal(request.headers.authorization, 'Bearer key-1');
    assert.match(String(request.headers['content-type']), /^application\/json/);
    assert.equal(request.headers['correlation-id'], undefined);
    // The key goes in the header only, never in the address.
    assert.equal(request.url.includes('key-1'), false);
    for (const value of ['ada.corvelli@example.com', 'tok-99812', 'u-ada-1']) {
      assert.equal(request.text.includes(value), false, request.text);
    }
    const notice = noticeOf(0);
    testMatch.like(notice, {
      errors: [{ type: 'leyyo.core.BaseError' }],
      context: {
        notifier: { name: 'leyyo' },
        environment: 'staging',
        severity: 'error',
        os: process.platform,
      },
      environment: {
        error_status: 503,
        trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
        span_id: '00f067aa0ba902b7',
        ctx_kind: 'http',
        call: { 'http.route': '/broken' },
      },
      session: {},
      params: { invoiceId: 7, token: '[Redacted]' },
    });
    const [error] = notice['errors'] as { message: string; backtrace: Record<string, unknown>[] }[];
    assert.ok(error?.message.startsWith('Mail to '), error?.message);
    assert.ok(error?.message.includes('[Redacted]'), error?.message);
    const [frame] = error?.backtrace ?? [];
    assert.equal(typeof frame?.['file'], 'string');
    assert.equal(typeof frame?.['line'], 'number');
    assert.ok(
      error?.backtrace.some((f) => f['function'] === 'InvoiceController.broken'),
      JSON.stringify(error?.backtrace),
    );
  });

  test('[error-t44] a chosen 4xx is a warning, a developer error marked; the project id is a part of the address', async () => {
    open({ ERROR_INCLUDE: 'velo.invoice.*', ERROR_AIRBRAKE_PROJECT_ID: 'a b/7' });
    await invoke('locked');
    await flushed();
    const wiring = new DeveloperError(
      'airbrake-test.bad-wiring',
      'The invoice store is not wired',
      {
        hint: 'h',
        fix: 'f',
      },
    );
    assert.equal(errorReports.report(wiring, 409), true);
    await flushed();
    assert.equal(requests()[0]?.path, '/api/v3/projects/a%20b%2F7/notices');
    testMatch.like(noticeOf(0), {
      errors: [{ type: 'velo.invoice.InvoiceLockedError', message: 'Invoice is locked' }],
      context: { severity: 'warning', environment: 'development' },
      environment: { error_status: 409 },
      params: { invoiceId: 7 },
    });
    assert.equal(
      (noticeOf(0)['environment'] as Record<string, unknown>)['leyyo_developer_error'],
      undefined,
    );
    testMatch.like(noticeOf(1), {
      errors: [{ type: 'leyyo.core.DeveloperError' }],
      context: { severity: 'error' },
      environment: { leyyo_developer_error: true },
    });
  });

  test('[error-t45] a refused notice is logged, never thrown; the stop sends the notices left, then nothing goes', async () => {
    open();
    answers.push(401);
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

// Runs against a real Errbit when ERROR_AIRBRAKE_HOST, ERROR_AIRBRAKE_PROJECT_ID and
// ERROR_AIRBRAKE_PROJECT_KEY are set, and reads the notice back as a problem of the app through
// the API of Errbit with the token of one of its users, ERROR_AIRBRAKE_ERRBIT_TOKEN (a key of the
// tests only); skipped otherwise. The ly-errbit container of leyyo/docker-compose gives all four.
const live = testTool.envOf('ERROR_AIRBRAKE');
const liveHost = live['host'];
const liveKey = live['projectKey'];
const liveToken = live['errbitToken'];

/** The problems of Errbit whose message holds `marker`, once it has them. */
async function liveProblemsOf(marker: string): Promise<Record<string, unknown>[]> {
  const until = Date.now() + 30_000;
  for (;;) {
    // Errbit takes the token of a user as the `auth_token` parameter only (a header is refused).
    const response = await fetch(
      `${liveHost ?? ''}/api/v1/problems.json?auth_token=${encodeURIComponent(liveToken ?? '')}`,
    );
    assert.equal(response.status, 200, await response.clone().text());
    const problems = (await response.json()) as Record<string, unknown>[];
    const found = problems.filter((p) => String(p['message']).includes(marker));
    if (found.length > 0 || Date.now() > until) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe.skipIf(liveHost === undefined || liveKey === undefined || liveToken === undefined)(
  'a real Errbit',
  { timeout: 60_000 },
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/error-airbrake',
      target: 'Errbit (errbit/errbit:latest)',
      kind: 'container',
    });
    test('[error-t46] a reported error is taken by Errbit and shows, masked, as a problem of the app', async () => {
      if (provider.find(FetchProvider) === undefined) {
        FetchProvider.create().client({ timeoutMs: 10_000 }).attach();
      }
      config.load({
        sources: [
          testTool.source({
            ...Object.fromEntries(
              Object.entries(process.env).filter(([k]) => k.startsWith('ERROR_AIRBRAKE_')),
            ),
            DEPLOY_ENV: 'staging',
          }),
        ],
      });
      host = new AirbrakeHost();
      host.open(host.optionsOf(liveKey ?? ''));
      const marker = randomUUID().replaceAll('-', '');
      const error = new BaseError('Ledger {{ledgerId}} sync failed with {{token}}', {
        ledgerId: marker,
        token: 'tok-99812',
        $status: 503,
      });
      assert.equal(errorReports.report(error, 503), true);
      await flushed();
      const [problem, ...others] = await liveProblemsOf(marker);
      assert.equal(others.length, 0);
      testMatch.like(problem, { environment: 'staging' });
      const text = JSON.stringify(problem);
      assert.equal(text.includes('tok-99812'), false, text);
      assert.ok(text.includes('[Redacted]'), text);
    });

    test('[error-t57] a key Errbit does not know is refused by it (422): logged, never thrown, and no problem shows', async () => {
      if (provider.find(FetchProvider) === undefined) {
        FetchProvider.create().client({ timeoutMs: 10_000 }).attach();
      }
      config.load({
        sources: [
          testTool.source({ ERROR_AIRBRAKE_HOST: liveHost, ERROR_AIRBRAKE_PROJECT_ID: '1' }),
        ],
      });
      host = new AirbrakeHost();
      host.open(host.optionsOf(`unknown-${randomUUID()}`));
      const lines = logger.$testCapture();
      const marker = randomUUID().replaceAll('-', '');
      const failure = (): BaseError =>
        new BaseError('Ledger {{ledgerId}} sync failed', { ledgerId: marker, $status: 503 });
      assert.equal(errorReports.report(failure(), 503), true);
      await flushed();
      const warning = lines.find((l) => l.message === 'an error report was not taken by Airbrake');
      assert.ok(warning !== undefined, JSON.stringify(lines.map((l) => l.message)));
      assert.ok(JSON.stringify(warning).includes('422'), JSON.stringify(warning));
      // The same notice with the key of the app is taken, so the refusal was the key's.
      await host.stop();
      host = new AirbrakeHost();
      host.open(host.optionsOf(liveKey ?? ''));
      assert.equal(errorReports.report(failure(), 503), true);
      await flushed();
      const problems = await liveProblemsOf(marker);
      assert.equal(problems.length, 1);
      testMatch.like(problems[0], { notices_count: 1 });
    });
  },
);
