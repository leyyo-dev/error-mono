import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  $leyyoUncaughtHandler,
  asl,
  BaseError,
  callDeadline,
  compileHandler,
  config,
  Container,
  defineAslRules,
  defineNamespace,
  defineEndpoint,
  defineEnricher,
  defineHost,
  defineInterceptor,
  DeveloperError,
  ErrorDef,
  logger,
  pipeline,
  testResets,
  type HookCall,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  ErrorReportHost,
  ErrorReportsConfig,
  errorReports,
  type ErrorReport,
  type ErrorReportTarget,
} from '@leyyo/error';

/** The namespace of the errors of an application the tests stand in for (`velo.invoice.*`). */
const VELO_INVOICE = defineNamespace('velo.invoice');

@ErrorDef(VELO_INVOICE)
class InvoiceLockedError extends BaseError {}

@ErrorDef(VELO_INVOICE)
class InvoiceMissingError extends BaseError {}

const hostDef = defineHost({ fqn: 'error-reports-test.Controller', context: 'http' });
const Controller = hostDef.factory(() => hostDef.decorate());
const routeDef = defineEndpoint<string>({ fqn: 'error-reports-test.Route', context: 'http' });
const Route = routeDef.factory((path: string) => routeDef.decorate(path));

const call = defineAslRules<{ route: string; userId: string }>('error-reports-test.Call', {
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

  @Route('/missing')
  missing(): never {
    throw new InvoiceMissingError('Invoice is missing', { $status: 404 });
  }

  @Route('/native')
  native(): never {
    throw new TypeError('cannot read properties of undefined');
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

/** The reports the fake target got, and the limit it was closed within. */
const reports: ErrorReport[] = [];
let closedWithin: number | undefined;

/** Stands in for a tracker (Sentry, an error server): it keeps what it is handed. */
const fakeTarget: ErrorReportTarget = {
  name: 'fake',
  send: (report) => {
    reports.push(report);
  },
  flush: () => Promise.resolve(true),
  close: (timeoutMs) => {
    closedWithin = timeoutMs;
    return Promise.resolve(true);
  },
};

let host: ErrorReportHost | undefined;

/** Loads the config and sends the reports to the fake target. */
function open(values: Record<string, unknown> = {}): ErrorReportHost {
  config.load({ sources: [testTool.source(values)] });
  host = new ErrorReportHost();
  host.use(fakeTarget);
  return host;
}

/** The names of the reports so far. */
const names = (): unknown[] => reports.map((r) => r.name);

afterEach(async () => {
  vi.restoreAllMocks();
  await host?.stop();
  host = undefined;
  reports.length = 0;
  closedWithin = undefined;
  await testResets.$testRun();
});

describe('the config and the host', () => {
  test('[error-t11] ERROR_* are read with their defaults; the stop flushes once, within the setting and the hook', async () => {
    config.load({
      sources: [
        testTool.source({
          ERROR_INCLUDE: 'velo.invoice.*;velo.auth.LoginRefusedError',
          ERROR_EXCLUDE: 'velo.invoice.InvoiceMissingError',
        }),
      ],
    });
    testMatch.same(config.get(ErrorReportsConfig).include, [
      'velo.invoice.*',
      'velo.auth.LoginRefusedError',
    ]);
    testMatch.same(config.get(ErrorReportsConfig).exclude, ['velo.invoice.InvoiceMissingError']);
    assert.equal(config.get(ErrorReportsConfig).maxPerSecond, 10);
    assert.equal(config.get(ErrorReportsConfig).flushTimeoutMs, 2000);
    await testResets.$testRun();
    open({ ERROR_FLUSH_TIMEOUT_MS: '500' });
    const hook: HookCall = {
      stage: 'shutdown',
      signal: new AbortController().signal,
      timeoutMs: 300,
    };
    await host?.stop(hook);
    // Nine tenths of the hook's 300 ms, below the setting.
    assert.equal(closedWithin, 270);
    assert.equal(errorReports.target, undefined);
    // A second host (or a second stop) has nothing left to flush.
    closedWithin = undefined;
    await new ErrorReportHost().stop();
    assert.equal(closedWithin, undefined);
    // Without the hook's limit the setting alone.
    host?.use(fakeTarget);
    await host?.stop();
    assert.equal(closedWithin, 500);
  });
});

describe('the errors reported', () => {
  test('[error-t74] the report of a call past its deadline is sent without that deadline', () => {
    open();
    let left: number | undefined = -1;
    let correlationId: string | undefined;
    host?.use({
      name: 'http',
      send: (report) => {
        left = callDeadline.remainingMs;
        correlationId = report.correlationId;
      },
      flush: () => Promise.resolve(true),
      close: () => Promise.resolve(true),
    });
    asl.run(
      'http',
      () => {
        callDeadline.set(0);
        assert.equal(callDeadline.remainingMs, 0);
        assert.equal(errorReports.report(new BaseError('late', { $status: 503 })), true);
      },
      { correlationId: 'corr-late' },
    );
    assert.equal(left, undefined);
    // What the report says about the call is read before.
    assert.equal(correlationId, 'corr-late');
  });

  test('[error-t75] an error reported from another call, or outside one, tells the call it was created in', () => {
    open();
    const reports: ErrorReport[] = [];
    host?.use({
      name: 'http',
      send: (report) => reports.push(report),
      flush: () => Promise.resolve(true),
      close: () => Promise.resolve(true),
    });
    const make = () =>
      asl.run('http', () => new BaseError('kept', { $status: 503 }), { correlationId: 'corr-1' });
    errorReports.report(make());
    asl.run(
      'event',
      () => {
        errorReports.report(make());
        errorReports.report(new BaseError('own', { $status: 503 }));
      },
      { correlationId: 'corr-2' },
    );
    assert.deepEqual(
      reports.map((r) => [r.correlationId, r.contextKind]),
      [
        ['corr-1', 'http'],
        ['corr-1', 'http'],
        ['corr-2', 'event'],
      ],
    );
  });

  test('[error-t12] a 4xx goes only when the rules choose its name; the most specific name decides', async () => {
    open();
    await invoke('locked');
    await invoke('missing');
    assert.equal(reports.length, 0);
    await host?.stop();
    await testResets.$testRun();
    open({
      ERROR_INCLUDE: 'velo.invoice.*',
      ERROR_EXCLUDE: 'velo.invoice.InvoiceMissingError',
    });
    await invoke('locked');
    await invoke('missing');
    testMatch.same(names(), ['velo.invoice.InvoiceLockedError']);
    testMatch.like(reports[0], { status: 409, isServerError: false, isDeveloperError: false });
  });

  test('[error-t13] the rule of the names: the name itself, the longest prefix, then *; an exclusion wins a tie', () => {
    config.load({ sources: [testTool.source({})] });
    const change = { actor: 'test' };
    errorReports.setRules({ include: ['*'], exclude: ['velo.invoice.*'] }, change);
    assert.equal(errorReports.isChosen('velo.order.OrderLockedError'), true);
    assert.equal(errorReports.isChosen('velo.invoice.InvoiceLockedError'), false);
    // The prefix covers its own name too.
    assert.equal(errorReports.isChosen('velo.invoice'), false);
    assert.equal(errorReports.isChosen('velo.invoices.X'), true);
    errorReports.setRules(
      { include: ['velo.invoice.InvoiceLockedError'], exclude: ['velo.invoice.*'] },
      change,
    );
    assert.equal(errorReports.isChosen('velo.invoice.InvoiceLockedError'), true);
    errorReports.setRules({ include: ['velo.invoice.*'], exclude: ['velo.invoice.*'] }, change);
    assert.equal(errorReports.isChosen('velo.invoice.InvoiceLockedError'), false);
    errorReports.setRules({ include: [], exclude: [] }, change);
    assert.equal(errorReports.isChosen('velo.invoice.InvoiceLockedError'), false);
  });

  test('[error-t14] a developer error goes whatever the rules say; a 5xx too', () => {
    open({ ERROR_EXCLUDE: '*' });
    const wiring = new DeveloperError('error-reports-test.bad-wiring', 'The store is not wired', {
      hint: 'h',
      fix: 'f',
    });
    assert.equal(errorReports.report(wiring, 409), true);
    assert.equal(errorReports.report(new InvoiceLockedError('wrapped', { $status: 409 })), true);
    assert.equal(
      errorReports.report(new InvoiceLockedError('locked', { $status: 409 }), 409),
      false,
    );
    testMatch.like(reports, [
      {
        name: 'leyyo.core.DeveloperError',
        status: 409,
        isDeveloperError: true,
        isServerError: false,
      },
      { name: 'velo.invoice.InvoiceLockedError', status: 500, isServerError: true },
    ]);
    assert.equal(reports.length, 2);
  });

  test('[error-t15] an error that is not a leyyo error goes as a 500 with its masked message', async () => {
    open();
    await invoke('native');
    testMatch.like(reports, [
      { name: 'TypeError', message: 'cannot read properties of undefined', status: 500 },
    ]);
  });

  test('[error-t16] one error goes once, also when an error made from it ends the call', () => {
    open();
    const first = new BaseError('Database is gone', { $status: 503 });
    assert.equal(errorReports.report(first, 503), true);
    assert.equal(errorReports.report(first, 503), false);
    assert.equal(errorReports.report(BaseError.from(first), 500), false);
    assert.equal(reports.length, 1);
  });

  test('[error-t17] past ERROR_MAX_PER_SECOND the reports are dropped and counted in one warning', () => {
    open({ ERROR_MAX_PER_SECOND: '2' });
    const lines = logger.$testCapture();
    const sent = Array.from({ length: 5 }, () =>
      errorReports.report(new BaseError('Database is gone', { $status: 503 })),
    );
    testMatch.same(sent, [true, true, false, false, false]);
    // The next second warns once with the count.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
    assert.equal(errorReports.report(new BaseError('Database is gone', { $status: 503 })), true);
    const warning = lines.find(
      (l) => l.message === 'error reports were dropped: past the limit per second',
    );
    testMatch.like(warning?.fields, { dropped: 3, maxPerSecond: 2 });
  });

  test('[error-t18] a target of its own (an error server) takes the masked reports with the call context', async () => {
    open({ ERROR_INCLUDE: 'velo.invoice.*' });
    await invoke('broken');
    await invoke('locked');
    testMatch.like(reports, [
      {
        name: 'leyyo.core.BaseError',
        status: 503,
        isServerError: true,
        isDeveloperError: false,
        params: { invoiceId: 7, token: '[Redacted]' },
        contextKind: 'http',
        attributes: { 'http.route': '/broken' },
      },
      { name: 'velo.invoice.InvoiceLockedError', status: 409, isServerError: false },
    ]);
    const [first] = reports;
    assert.ok(first !== undefined);
    assert.equal(typeof first.correlationId, 'string');
    const written = JSON.stringify(reports);
    for (const value of ['ada.corvelli@example.com', 'tok-99812', 'u-ada-1']) {
      assert.equal(written.includes(value), false, written);
    }
    assert.ok(first.message.startsWith('Mail to '), first.message);
    // Only the frames of the stack: its first line held the message before it was masked.
    const stack = first.stack ?? '';
    assert.ok(stack.trimStart().startsWith('at '), stack);
    await host?.stop();
    host = undefined;
    assert.equal(closedWithin, 2000);
  });
});

describe('the rules from the hub', () => {
  // The hub's side (the channel, the versions, the audit, the rules asked at start) is tested in
  // @leyyo/app-hub with a stand-in target; here the target's side: what `setRules` does.
  test('[error-t19] rules set from the hub replace the configured ones: the next 4xx they name goes, 5xx stays', async () => {
    open({ ERROR_INCLUDE: 'velo.order.*' });
    await invoke('locked');
    assert.equal(reports.length, 0);
    const lines = logger.$testCapture();
    errorReports.setRules(
      { include: ['velo.invoice.InvoiceLockedError'], exclude: ['*'] },
      { actor: 'central', reason: 'incident 7' },
    );
    assert.equal(errorReports.isFromHub, true);
    testMatch.same(errorReports.rules, {
      include: ['velo.invoice.InvoiceLockedError'],
      exclude: ['*'],
    });
    assert.ok(lines.some((l) => l.message === 'error report rules changed'));
    await invoke('locked');
    await invoke('missing');
    await invoke('broken');
    testMatch.same(names(), ['velo.invoice.InvoiceLockedError', 'leyyo.core.BaseError']);
    // Without lists the configuration's rules apply again.
    errorReports.setRules(undefined, { actor: 'central' });
    assert.equal(errorReports.isFromHub, false);
    testMatch.same(errorReports.rules, { include: ['velo.order.*'], exclude: [] });
  });
});

/** An enricher and an interceptor of the whole application, each failing on its route. */
const failingEnricher = defineEnricher({ fqn: 'error-reports-test.Enrich', contexts: ['http'] });
failingEnricher.setCallback((ctx) => {
  if (ctx.member === 'enriched') {
    throw new BaseError('Enricher broke', { $status: 503 });
  }
});
const failingInterceptor = defineInterceptor({
  fqn: 'error-reports-test.Intercept',
  contexts: ['http'],
  wraps: 'call',
});
failingInterceptor.setCallback(async (ctx, _options, next) => {
  if (ctx.member === 'intercepted') {
    throw new BaseError('Interceptor broke', { $status: 502 });
  }
  return next();
});

@Controller()
class FrontController {
  @Route('/enriched')
  enriched(): string {
    return 'never';
  }

  @Route('/intercepted')
  intercepted(): string {
    return 'never';
  }
}

describe('the errors the core hands over (errorReportHook)', () => {
  test('[error-t26] the error of an enricher and of an interceptor of the whole application is reported', async () => {
    open();
    pipeline.use(failingInterceptor);
    pipeline.use(failingEnricher);
    for (const member of ['enriched', 'intercepted']) {
      const plan = compileHandler(FrontController, member, {
        container: new Container({ classes: [FrontController] }),
      });
      testMatch.like(await plan.invoke({}), { ok: false });
    }
    testMatch.like(reports, [
      { message: 'Enricher broke', status: 503, isServerError: true },
      { message: 'Interceptor broke', status: 502, isServerError: true },
    ]);
  });

  test('[error-t27] an error a mapper changed is reported once, as thrown, with the status and the name of the answer', async () => {
    open({ ERROR_INCLUDE: 'velo.invoice.InvoiceLockedError' });
    pipeline.mapError(
      InvoiceLockedError,
      () => new InvoiceMissingError('Invoice is missing', { $status: 404 }),
    );
    // A 503 a mapper answers as a 409 is no fault of the service any more: not mandatory.
    pipeline.mapError(BaseError, (e) =>
      e instanceof InvoiceLockedError ? e : new BaseError('Conflict', { $status: 409 }),
    );
    await invoke('locked');
    await invoke('broken');
    testMatch.like(reports, [
      {
        name: 'velo.invoice.InvoiceLockedError',
        answeredAs: 'velo.invoice.InvoiceMissingError',
        status: 404,
        isServerError: false,
      },
    ]);
    assert.equal(reports.length, 1);
  });

  test('[error-t28] an uncaught error is reported and the target flushed before the exit; without a target nothing listens', async () => {
    logger.$testCapture();
    const flushed: number[] = [];
    config.load({ sources: [testTool.source({})] });
    host = new ErrorReportHost();
    host.use({
      ...fakeTarget,
      flush: (timeoutMs) => {
        flushed.push(timeoutMs);
        return Promise.resolve(true);
      },
    });
    const codes: number[] = [];
    await $leyyoUncaughtHandler({ exit: (code) => codes.push(code), flushTimeoutMs: 300 })(
      'exception',
      new TypeError('boom'),
    );
    testMatch.same(codes, [1]);
    testMatch.same(flushed, [300]);
    testMatch.like(reports, [{ name: 'TypeError', status: 500, isServerError: true }]);
    errorReports.use(undefined);
    await $leyyoUncaughtHandler({ exit: (code) => codes.push(code) })(
      'rejection',
      new TypeError('again'),
    );
    assert.equal(reports.length, 1);
  });
});
