import {
  asl,
  BaseError,
  callAttributes,
  CommonConfig,
  config,
  DeveloperError,
  errorOrigin,
  errorReportHook,
  getFqn,
  logger,
  nameMatcher,
  systemInfo,
  testResets,
  tracing,
  type ErrorReportEvent,
  type ErrorReportListener,
  type LogContext,
} from '@leyyo/core';
import { ErrorReportsConfig } from './config/error-reports.config.ts';
import type { ErrorReport, ErrorReportTarget } from './error-report-target.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('ErrorReports'));

/**
 * The names of the errors reported beside the mandatory ones (`ERROR_INCLUDE`,
 * `ERROR_EXCLUDE`, or the hub's): an FQN, a prefix ending with `.*`, or `*`.
 */
export interface ErrorReportRules {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

/** Who changed the rules, for the log line of the change. */
export interface ErrorReportRulesChange {
  readonly actor: string;
  readonly reason?: string;
}

/**
 * Chooses the errors a service reports to its error tracker and hands them to the target: every
 * error answered with 5xx and every developer error, whatever the rules say, and the others whose
 * name the rules choose. While a target is set it listens to `errorReportHook` of `@leyyo/core`,
 * which hands it every error that ends a call (wherever it was thrown: an enricher, a check, an
 * interceptor, the handler), the uncaught ones and a failed start. It is the `ErrorReportRulesTarget` of the hub's error reports area
 * (`hubAreas.errorReports(errorReports)` of `@leyyo/app-hub`). The target is replaceable: Sentry
 * (`SentryTarget` of `@leyyo/error-sentry`) or any other `ErrorReportTarget`.
 */
export interface ErrorReports {
  /** The target the reports go to; `undefined` while none is set (nothing is reported). */
  readonly target: ErrorReportTarget | undefined;
  /** The rules in effect: the hub's after a change of it, else the configuration's. */
  readonly rules: ErrorReportRules;
  /** Whether the rules in effect came from the hub. */
  readonly isFromHub: boolean;
  /**
   * Sets the target and listens to `errorReportHook` of `@leyyo/core`; `undefined` stops the
   * reports and the listening.
   */
  use(target: ErrorReportTarget | undefined): void;
  /**
   * Replaces the rules of the configuration until the next change; `undefined` goes back to them.
   * The mandatory errors stay reported.
   */
  setRules(rules: ErrorReportRules | undefined, change: ErrorReportRulesChange): void;
  /**
   * Whether an error of the name is chosen by the rules (`nameMatcher.isChosen` of `@leyyo/core`):
   * the most specific name it matches decides (the name itself, then the longest `prefix.*`, then
   * `*`), an exclusion winning on the same name; no match is not chosen.
   */
  isChosen(name: string): boolean;
  /**
   * Reports an error that ended a call answered with `status` (500 without one) when it is
   * mandatory or chosen, once: an error reported already, or one made from it, is not reported
   * again. Never throws. Returns whether it was handed to the target. The core's hook calls it for
   * every error it sees; call it only for an error that ends work the core does not run.
   * @param thrown - What was thrown, before any error mapper.
   * @param status - The status the call was answered with.
   * @param answered - The error the call was answered with when an error mapper changed it; it
   *   is named in the report (`answeredAs`) and never reported on its own.
   */
  report(thrown: unknown, status?: number, answered?: object): boolean;
  /** Sends the reports left and lets the target go, at most `timeoutMs`. */
  close(timeoutMs: number): Promise<void>;
  /** Back to no target, the configuration's rules and no counts. Only for tests. */
  $testReset(): void;
}

class ErrorReportsImpl implements ErrorReports {
  private _target: ErrorReportTarget | undefined;
  private _hubRules: ErrorReportRules | undefined;
  /** The errors reported, so one error goes once. */
  private readonly _reported = new WeakSet<object>();
  /** The second the reports are counted for, how many went in it, and those dropped. */
  private _second = 0;
  private _sentInSecond = 0;
  private _dropped = 0;
  /** Whether a failure of the target was logged already. */
  private _hasFailed = false;
  /** Takes the listener off `errorReportHook`; set while a target is. */
  private _stopListening: (() => void) | undefined;
  /** What `errorReportHook` hands over goes to `report`; its flush is the target's. */
  private readonly _listener: ErrorReportListener = {
    name: 'leyyo.error.ErrorReports',
    report: (event: ErrorReportEvent) => {
      this.report(event.error, event.status, event.answered);
    },
    flush: (timeoutMs: number) => this._target?.flush(timeoutMs) ?? Promise.resolve(true),
  };

  get target(): ErrorReportTarget | undefined {
    return this._target;
  }

  get rules(): ErrorReportRules {
    if (this._hubRules !== undefined) {
      return this._hubRules;
    }
    if (!config.isLoaded) {
      return { include: [], exclude: [] };
    }
    const { include, exclude } = config.get(ErrorReportsConfig);
    return { include, exclude };
  }

  get isFromHub(): boolean {
    return this._hubRules !== undefined;
  }

  use(target: ErrorReportTarget | undefined): void {
    this._target = target;
    if (target === undefined) {
      this._stopListening?.();
      this._stopListening = undefined;
    } else {
      this._stopListening ??= errorReportHook.listen(this._listener);
    }
  }

  setRules(rules: ErrorReportRules | undefined, change: ErrorReportRulesChange): void {
    this._hubRules =
      rules === undefined
        ? undefined
        : { include: [...rules.include], exclude: [...rules.exclude] };
    log.info('error report rules changed', {
      actor: change.actor,
      ...(change.reason === undefined ? {} : { reason: change.reason }),
      ...(rules === undefined
        ? { back: 'config' }
        : { include: rules.include, exclude: rules.exclude }),
    });
  }

  isChosen(name: string): boolean {
    const { include, exclude } = this.rules;
    return nameMatcher.isChosen(name, include, exclude);
  }

  report(thrown: unknown, status = 500, answered?: object): boolean {
    try {
      return this._report(thrown, status, answered);
    } catch (e) {
      this._failed(e);
      return false;
    }
  }

  async close(timeoutMs: number): Promise<void> {
    const target = this._target;
    this.use(undefined);
    if (target === undefined) {
      return;
    }
    try {
      if (!(await target.close(timeoutMs))) {
        log.warn('error reports not flushed: the target did not answer in time', {
          target: target.name,
          timeoutMs,
        });
      }
    } catch (e) {
      log.warn('error reports not flushed', e, { target: target.name });
    }
  }

  $testReset(): void {
    this.use(undefined);
    this._hubRules = undefined;
    this._second = 0;
    this._sentInSecond = 0;
    this._dropped = 0;
    this._hasFailed = false;
  }

  private _report(thrown: unknown, status: number, answered: object | undefined): boolean {
    const target = this._target;
    if (target === undefined || typeof thrown !== 'object' || thrown === null) {
      return false;
    }
    const mapped = answered === undefined || answered === thrown ? undefined : answered;
    if (this._isReported(thrown, mapped)) {
      return false;
    }
    const error = thrown instanceof BaseError ? thrown : undefined;
    const isServerError = status >= 500 && !this._isRefusal(error);
    const isDeveloperError = this._isDeveloperError(thrown);
    const name = this._nameOf(thrown);
    if (!isServerError && !isDeveloperError && !this.isChosen(name)) {
      return false;
    }
    this._reported.add(thrown);
    if (!this._canSend(Date.now())) {
      this._dropped++;
      return false;
    }
    const report = this._reportOf(
      thrown,
      error,
      { name, status, isServerError, isDeveloperError },
      mapped,
    );
    // In a context of its own: the call has ended, perhaps because its deadline passed, and a
    // request made in it would take that deadline over and never be sent.
    asl.run('error-report', () => {
      target.send(report);
    });
    return true;
  }

  /**
   * Whether the error was reported already, or is one made from a reported one (`from`, `cast` over
   * it): the same error, marked so. The error a mapper answered with (`mapped`) is the same error
   * too, never a report of its own.
   */
  private _isReported(thrown: object, mapped: object | undefined): boolean {
    if (mapped !== undefined) {
      this._reported.add(mapped);
    }
    if (this._reported.has(thrown)) {
      return true;
    }
    if (thrown instanceof BaseError && thrown.$causes.some((c) => this._reported.has(c))) {
      this._reported.add(thrown);
      return true;
    }
    return false;
  }

  /**
   * The report of an error: its public JSON (masked), its frames and the call's context, with the
   * kind already decided by `report`, and the name of the error a mapper answered with.
   */
  private _reportOf(
    thrown: object,
    error: BaseError | undefined,
    kind: Pick<ErrorReport, 'name' | 'status' | 'isServerError' | 'isDeveloperError'>,
    mapped: object | undefined,
  ): ErrorReport {
    const origin = this._originElsewhere(error);
    const ids = origin ?? tracing.activeIds();
    const correlationId = origin === undefined ? asl.correlationId : origin.correlationId;
    const contextKind = origin === undefined ? asl.kind : origin.kind;
    const stack = this._framesOf((thrown as { stack?: unknown }).stack);
    let message: string;
    let params: Readonly<Record<string, unknown>> = {};
    let items: readonly unknown[] | undefined;
    if (error === undefined) {
      // Not a leyyo error (a TypeError of a library): its message as the log writes it.
      const masked = logger.mask(thrown) as { message?: unknown } | string;
      message =
        typeof masked === 'object' && typeof masked.message === 'string'
          ? masked.message
          : '[Redacted]';
    } else {
      // The params leave masked as a log line masks them (the core's public params masker).
      const json = error.toPublicJSON();
      message = json.message;
      params = json.params;
      items = json.items;
    }
    return {
      name: kind.name,
      // Named only when a mapper changed a leyyo error: a native one is always cast on its way out.
      ...(error === undefined || mapped === undefined ? {} : { answeredAs: this._nameOf(mapped) }),
      message,
      params,
      ...(items === undefined ? {} : { items }),
      ...(stack === undefined ? {} : { stack }),
      status: kind.status,
      isServerError: kind.isServerError,
      isDeveloperError: kind.isDeveloperError,
      service: systemInfo.serviceName ?? 'unknown',
      ...(systemInfo.version === undefined ? {} : { serviceVersion: systemInfo.version }),
      pod: systemInfo.instance,
      environment: config.isLoaded ? config.get(CommonConfig).deployEnv : 'development',
      ...(correlationId === undefined ? {} : { correlationId }),
      ...(ids?.traceId === undefined ? {} : { traceId: ids.traceId }),
      ...(ids?.spanId === undefined ? {} : { spanId: ids.spanId }),
      ...(contextKind === undefined ? {} : { contextKind }),
      // The route and the caller of the reporting call say nothing about the call it came from.
      attributes: origin === undefined ? callAttributes.read() : {},
      at: new Date().toISOString(),
    };
  }

  /**
   * The ids of the call the error was created in, when that is another flow than the reporting
   * one: an error kept and reported later, or reported outside a call.
   */
  private _originElsewhere(error: BaseError | undefined): LogContext | undefined {
    const origin = errorOrigin.find(error);
    if (
      origin === undefined ||
      (asl.isActive &&
        (origin.contextId === asl.contextId || origin.correlationId === asl.correlationId))
    ) {
      return undefined;
    }
    return origin;
  }

  /** The `    at ...` lines of a stack; the lines before them hold the message unmasked. */
  private _framesOf(stack: unknown): string | undefined {
    if (typeof stack !== 'string') {
      return undefined;
    }
    const frames = stack.split('\n').filter((l) => /^\s+at /.test(l));
    return frames.length === 0 ? undefined : frames.join('\n');
  }

  /** The FQN of the error's class, or its name without one. */
  private _nameOf(thrown: object): string {
    const name = (thrown as { name?: unknown }).name;
    return getFqn(thrown.constructor) ?? (typeof name === 'string' ? name : 'Error');
  }

  /** Whether the error is a developer error or wraps one (its `$causes`, a native `cause`). */
  private _isDeveloperError(thrown: object): boolean {
    let current: unknown = thrown;
    for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
      if (current instanceof DeveloperError) {
        return true;
      }
      if (current instanceof BaseError) {
        return current.$causes.some((c) => c instanceof DeveloperError);
      }
      current = (current as { cause?: unknown }).cause;
    }
    return false;
  }

  /**
   * Whether the error is a refusal made on purpose (an open circuit, `isRefusal` of
   * `@ErrorDef`): what made it was reported where it happened, so its 503 on every call is not
   * mandatory, as the core logs it at warn without a stack.
   */
  private _isRefusal(error: BaseError | undefined): boolean {
    return error !== undefined && (error.constructor as typeof BaseError).isRefusal === true;
  }

  /** Whether one more report fits into the current second; counts it when it does. */
  private _canSend(now: number): boolean {
    const maxPerSecond = config.isLoaded ? config.get(ErrorReportsConfig).maxPerSecond : 10;
    const second = Math.floor(now / 1000);
    if (second !== this._second) {
      this._second = second;
      this._sentInSecond = 0;
      if (this._dropped > 0) {
        log.warn('error reports were dropped: past the limit per second', {
          dropped: this._dropped,
          maxPerSecond,
        });
        this._dropped = 0;
      }
    }
    if (maxPerSecond > 0 && this._sentInSecond >= maxPerSecond) {
      return false;
    }
    this._sentInSecond++;
    return true;
  }

  /** Logs a failure of the reports once; the call's error goes on as it is. */
  private _failed(e: unknown): void {
    if (this._hasFailed) {
      return;
    }
    this._hasFailed = true;
    try {
      log.warn('an error could not be reported', e);
    } catch {
      // Nothing is left to report on.
    }
  }
}

/**
 * The error reports of the service: a host gives it its target (`ErrorReportHost.use`, `SentryHost`
 * of `@leyyo/error-sentry`).
 */
export const errorReports: ErrorReports = new ErrorReportsImpl();

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.error.error-reports', () => {
  errorReports.$testReset();
});
