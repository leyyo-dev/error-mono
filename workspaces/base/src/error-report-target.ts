import type { CallAttributeValue } from '@leyyo/core';

/**
 * One error as it leaves the service for an error tracker: what a log line of it holds (the FQN,
 * the message and the params masked as the logger masks them, the frames of the stack), with the
 * call it ended and the service it came from. The same for every target, so another tracker (an
 * error server) takes the reports Sentry takes.
 */
export interface ErrorReport {
  /** The FQN of the error's class, or its class name without one. */
  readonly name: string;
  /**
   * The FQN of the error the call was answered with, when an error mapper (`pipeline.mapError`)
   * turned the thrown leyyo error into another one; the report is of the thrown error, whose
   * class and stack say what went wrong, with the status of the answer.
   */
  readonly answeredAs?: string;
  /** The message as the log writes it: the template filled with the masked params. */
  readonly message: string;
  /** The params without the reserved `$` keys, masked (`@Pii`, `@Secret`, the PII keys). */
  readonly params: Readonly<Record<string, unknown>>;
  /** The errors a `MultipleError` holds, as their public JSON. */
  readonly items?: readonly unknown[];
  /**
   * The frames of the stack (`    at ...` lines) only: the first lines repeat the message before
   * it was masked, so they never leave.
   */
  readonly stack?: string;
  /** The status the call was answered with (400-599; 500 without one). */
  readonly status: number;
  /** Whether it was answered with 5xx: reported whatever the rules say. */
  readonly isServerError: boolean;
  /** Whether it is (or wraps) a developer error: reported whatever the rules say. */
  readonly isDeveloperError: boolean;
  /** `systemInfo.serviceName`. */
  readonly service: string;
  /** The version of the service's package.json. */
  readonly serviceVersion?: string;
  /** The instance (pod) it happened on. */
  readonly pod: string;
  /** `DEPLOY_ENV`. */
  readonly environment: string;
  /**
   * The correlation id of the call the error was created in (`errorOrigin` of the core), also when
   * it is reported from another call.
   */
  readonly correlationId?: string;
  /** The trace and span of the call, when a tracer is plugged in (`@leyyo/app-otel`). */
  readonly traceId?: string;
  readonly spanId?: string;
  /** The kind of the call's context: `http`, `event`, `queue`... */
  readonly contextKind?: string;
  /**
   * The call fields under their OpenTelemetry names (`callAttributes`): the route, the method, the
   * caller where the platform names it; personal data never. Empty when the error was created in
   * another call than the reporting one.
   */
  readonly attributes: Readonly<Record<string, CallAttributeValue>>;
  /**
   * When it was reported, ISO 8601.
   * @see ISO 8601
   */
  readonly at: string;
}

/**
 * Where the error reports go: Sentry (`SentryTarget` of `@leyyo/error-sentry`) first; an error
 * server of the platform implements the same and is given to `ErrorReportHost.use(...)` instead.
 */
export interface ErrorReportTarget {
  /** The name in log lines: `sentry`. */
  readonly name: string;
  /** Hands one report over; the sending happens in the background. */
  send(report: ErrorReport): void;
  /** Waits until the reports handed over are sent, at most `timeoutMs`; `false` when it ran out. */
  flush(timeoutMs: number): Promise<boolean>;
  /** Sends the reports left, at most `timeoutMs`, and lets the target go. */
  close(timeoutMs: number): Promise<boolean>;
}
