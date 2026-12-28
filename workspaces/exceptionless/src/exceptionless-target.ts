import type {
  Event,
  ExceptionlessClient,
  ISubmissionClient,
  Response as SubmissionResponse,
  StackFrameInfo,
  UserDescription,
} from '@exceptionless/node';
import { logger } from '@leyyo/core';
import {
  stackFrames,
  type ErrorReport,
  type ErrorReportTarget,
  type StackFrame,
} from '@leyyo/error';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('ExceptionlessTarget'));

/** The time one request to the server may take; the SDK sets none. */
const SEND_TIMEOUT_MS = 10_000;
/** The status the server answers a batch it took with. */
const TAKEN = 202;

/** The options of the Exceptionless target; the host fills them from `ExceptionlessConfig`. */
export interface ExceptionlessTargetOptions {
  /** The API key of the project, sent as `Authorization: Bearer ...`. */
  readonly apiKey: string;
  /** The address the events go to: the collector of Exceptionless, or a self-hosted server. */
  readonly serverUrl: string;
  /** The environment of the events, one of their tags. */
  readonly environment: string;
}

/**
 * The submission client of the SDK, watched: which batches are under way and how many events the
 * server took, so `flush` knows when the queue of the SDK is empty; a batch the server did not
 * take is logged.
 */
class SubmissionWatch implements ISubmissionClient {
  private readonly _inner: ISubmissionClient;
  private readonly _underWay = new Set<Promise<SubmissionResponse>>();
  private _taken = 0;

  constructor(inner: ISubmissionClient) {
    this._inner = inner;
  }

  /** The events the server took so far. */
  get taken(): number {
    return this._taken;
  }

  /** The batches under way. */
  get underWay(): readonly Promise<SubmissionResponse>[] {
    return [...this._underWay];
  }

  getSettings(version: number): ReturnType<ISubmissionClient['getSettings']> {
    return this._inner.getSettings(version);
  }

  submitEvents(events: Event[]): Promise<SubmissionResponse> {
    const sent = this._submit(events);
    this._underWay.add(sent);
    const forget = (): void => {
      this._underWay.delete(sent);
    };
    sent.then(forget, forget);
    return sent;
  }

  submitUserDescription(
    referenceId: string,
    description: UserDescription,
  ): Promise<SubmissionResponse> {
    return this._inner.submitUserDescription(referenceId, description);
  }

  submitHeartbeat(sessionIdOrUserId: string, closeSession: boolean): Promise<SubmissionResponse> {
    return this._inner.submitHeartbeat(sessionIdOrUserId, closeSession);
  }

  /** Sends one batch and counts it, or logs why it did not go; the SDK keeps or drops it. */
  private async _submit(events: Event[]): Promise<SubmissionResponse> {
    try {
      const response = await this._inner.submitEvents(events);
      if (response.status === TAKEN) {
        this._taken += events.length;
      } else {
        log.warn('error reports were not taken by Exceptionless', {
          status: response.status,
          count: events.length,
        });
      }
      return response;
    } catch (e) {
      log.warn('error reports did not reach Exceptionless', e);
      throw e;
    }
  }
}

/**
 * The error reports sent to Exceptionless, or to a self-hosted server: one error event per
 * report, through a client of its own. The SDK (`@exceptionless/node`) is loaded only here, on the
 * first `create`; the client is its plain `ExceptionlessClient`, never the `Exceptionless`
 * instance with the plugins of Node.js, so it adds no handlers of the process, reads nothing of
 * the machine or the requests and writes no `.exceptionless` folder: what goes is the masked
 * report. The SDK sends the events in batches (every 10 seconds, and it waits by itself after a
 * refusal); `flush` sends those left at once.
 */
export class ExceptionlessTarget implements ErrorReportTarget {
  readonly name = 'exceptionless';
  private readonly _client: ExceptionlessClient;
  private readonly _watch: SubmissionWatch;
  private readonly _environment: string;
  private readonly _handed = new Set<Promise<void>>();
  private _isClosed = false;

  private constructor(client: ExceptionlessClient, watch: SubmissionWatch, environment: string) {
    this._client = client;
    this._watch = watch;
    this._environment = environment;
  }

  /** Loads the SDK and makes the client. Nothing connects here; the first batch does. */
  static async create(options: ExceptionlessTargetOptions): Promise<ExceptionlessTarget> {
    const sdk = await import('@exceptionless/node');
    const client = new sdk.ExceptionlessClient();
    const watch = new SubmissionWatch(
      new sdk.DefaultSubmissionClient(client.config, (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }),
      ),
    );
    await client.startup((c) => {
      c.apiKey = options.apiKey;
      c.serverUrl = options.serverUrl;
      c.services.submissionClient = watch;
      c.includePrivateInformation = false;
      // No timer that asks the server for the project's settings; they come with the batches.
      c.updateSettingsWhenIdleInterval = -1;
      // It holds a repeated error back for 30 seconds to send it once with a count; the reports
      // are already bounded (`ERROR_MAX_PER_SECOND`) and `flush` has to send all of them.
      c.removePlugin('DuplicateCheckerPlugin');
    });
    return new ExceptionlessTarget(client, watch, options.environment);
  }

  /** Hands one report to the queue of the SDK; it goes with the next batch. */
  send(report: ErrorReport): void {
    if (this._isClosed) {
      return;
    }
    const handed = this._client.submitEvent(this._eventOf(report)).then(
      () => undefined,
      (e: unknown) => {
        log.warn('an error report was not queued for Exceptionless', e);
      },
    );
    this._handed.add(handed);
    void handed.finally(() => this._handed.delete(handed));
  }

  /** Sends the events of the queue at once, at most `timeoutMs`; `false` when it ran out. */
  async flush(timeoutMs: number): Promise<boolean> {
    return this._within(timeoutMs, this._drain());
  }

  /** Sends the events left, stops the timers of the SDK and takes no more reports. */
  async close(timeoutMs: number): Promise<boolean> {
    this._isClosed = true;
    return this._within(
      timeoutMs,
      this._drain().then(() => this._client.suspend()),
    );
  }

  /** `true` once `work` is done, `false` when `timeoutMs` ran out first. */
  private async _within(timeoutMs: number, work: Promise<void>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const ranOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
    });
    try {
      return await Promise.race([work.then(() => true), ranOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sends the queue of the SDK batch by batch, until a batch is not full or not taken. */
  private async _drain(): Promise<void> {
    await Promise.all([...this._handed]);
    for (;;) {
      const underWay = this._watch.underWay;
      if (underWay.length > 0) {
        await Promise.allSettled(underWay);
        // The SDK finishes its own round (in memory) before it takes the next one.
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      const before = this._watch.taken;
      await this._client.processQueue();
      if (this._watch.taken - before < this._client.config.submissionBatchSize) {
        return;
      }
    }
  }

  /** The error event of a report: the error with its frames, the call's context, masked. */
  private _eventOf(report: ErrorReport): Event {
    const frames = stackFrames
      .parse(report.stack)
      .filter((f) => f.file !== undefined)
      .map((f) => this._frameOf(f));
    return {
      type: 'error',
      date: new Date(report.at),
      message: report.message,
      tags: [this._environment, ...(report.isDeveloperError ? ['developer-error'] : [])],
      data: {
        '@error': {
          type: report.name,
          message: report.message,
          ...(frames.length === 0 ? {} : { stack_trace: frames }),
        },
        '@environment': { machine_name: report.pod, runtime_version: process.version },
        '@level': report.isServerError || report.isDeveloperError ? 'error' : 'warn',
        ...(report.serviceVersion === undefined ? {} : { '@version': report.serviceVersion }),
        service: report.service,
        error_status: report.status,
        ...(report.correlationId === undefined ? {} : { correlation_id: report.correlationId }),
        ...(report.traceId === undefined || report.spanId === undefined
          ? {}
          : { trace_id: report.traceId, span_id: report.spanId }),
        ...(report.contextKind === undefined ? {} : { ctx_kind: report.contextKind }),
        ...(report.answeredAs === undefined ? {} : { leyyo_answered_as: report.answeredAs }),
        params: report.params,
        ...(report.items === undefined ? {} : { items: report.items }),
        ...(Object.keys(report.attributes).length === 0 ? {} : { call: report.attributes }),
      },
    };
  }

  /** A frame as Exceptionless takes it: the method apart from the class it is declared in. */
  private _frameOf(frame: StackFrame): StackFrameInfo {
    const dot = frame.function?.lastIndexOf('.') ?? -1;
    return {
      ...(frame.function === undefined ? {} : { name: frame.function.slice(dot + 1) }),
      ...(frame.function === undefined || dot <= 0
        ? {}
        : { declaring_type: frame.function.slice(0, dot) }),
      ...(frame.file === undefined ? {} : { file_name: frame.file }),
      ...(frame.line === undefined ? {} : { line_number: frame.line }),
      ...(frame.column === undefined ? {} : { column: frame.column }),
    };
  }
}
