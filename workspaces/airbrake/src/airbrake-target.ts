import { logger, systemInfo, type TransportInsecure } from '@leyyo/core';
import { stackFrames, type ErrorReport, type ErrorReportTarget } from '@leyyo/error';
import { HttpClient } from '@leyyo/http';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('AirbrakeTarget'));

/** The time one send may take. */
const SEND_TIMEOUT_MS = 10_000;
/** Where the notifier is described, as the notice API asks of every notifier. */
const NOTIFIER_URL = 'https://github.com/leyyo-dev/error-mono';

/** The options of the Airbrake target; the host fills them from `AirbrakeConfig`. */
export interface AirbrakeTargetOptions {
  /** The address the notices go to: `https://api.airbrake.io`, or the address of an Errbit. */
  readonly host: string;
  /** The id of the project, a part of the notice address. */
  readonly projectId: string;
  /** The key of the project, sent as `Authorization: Bearer ...`. */
  readonly projectKey: string;
  /** The environment of the notices; the report's own (`DEPLOY_ENV`) without it. */
  readonly environment?: string;
  /** The exception from the transport policy for a plain `http://` host off loopback. */
  readonly insecure?: TransportInsecure;
}

/** A frame of the backtrace of a notice. */
interface NoticeFrame {
  readonly file: string;
  readonly line?: number;
  readonly column?: number;
  readonly function?: string;
}

/**
 * The error reports sent to Airbrake, or to a self-hosted Errbit, through the notice API (`POST
 * /api/v3/projects/{id}/notices`, one JSON notice a report), over `HttpClient` of `@leyyo/http`;
 * the application attaches an http-client provider (`@leyyo/http-fetch`). Not the notifier
 * (`@airbrake/node`): each `Notifier` adds handlers of the process (`uncaughtException` and
 * `unhandledRejection`, which end the process, and `beforeExit`) and asks Airbrake for a remote
 * config, while a target only sends the masked reports. Each report is one request in the
 * background; `flush` waits for those under way.
 */
export class AirbrakeTarget implements ErrorReportTarget {
  readonly name = 'airbrake';
  private readonly _client: HttpClient;
  private readonly _path: string;
  private readonly _environment: string | undefined;
  private readonly _pending = new Set<Promise<void>>();
  private _isClosed = false;

  /**
   * Makes the client of the notice API; nothing connects here, the first report does.
   * @throws {DeveloperError} `leyyo.core.transport.refused` for a plain `http://` host off
   * loopback without `insecure`.
   */
  constructor(options: AirbrakeTargetOptions) {
    const authorization = `Bearer ${options.projectKey}`;
    this._client = new HttpClient({
      name: 'airbrake',
      baseUrl: options.host,
      // A third party: no correlation id, no baggage; only its own credentials.
      shouldSendCorrelationId: false,
      shouldPropagate: false,
      timeoutMs: SEND_TIMEOUT_MS,
      // The project key of Airbrake, not a token of ours.
      signer: () => ({ authorization }),
      ...(options.insecure === undefined ? {} : { insecure: options.insecure }),
    });
    this._path = `api/v3/projects/${encodeURIComponent(options.projectId)}/notices`;
    this._environment = options.environment;
  }

  /** Hands one report over; the request goes in the background, its failure is logged. */
  send(report: ErrorReport): void {
    if (this._isClosed) {
      return;
    }
    const sent = this._client
      .post(this._path, this._noticeOf(report), {
        retry: false,
        // A signal of its own: without one the request takes the signal of the call it is made
        // in, and the call whose error it reports has ended, so the request would be canceled.
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      .then(
        () => undefined,
        (e: unknown) => {
          log.warn('an error report was not taken by Airbrake', e);
        },
      );
    this._pending.add(sent);
    void sent.finally(() => this._pending.delete(sent));
  }

  /** Waits for the requests under way, at most `timeoutMs`; `false` when it ran out. */
  async flush(timeoutMs: number): Promise<boolean> {
    if (this._pending.size === 0) {
      return true;
    }
    let timer: NodeJS.Timeout | undefined;
    const ranOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
    });
    try {
      return await Promise.race([Promise.all([...this._pending]).then(() => true), ranOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Waits for the requests under way and takes no more reports. */
  async close(timeoutMs: number): Promise<boolean> {
    this._isClosed = true;
    return this.flush(timeoutMs);
  }

  /** The notice of a report: the error with its backtrace, the context, the masked params. */
  private _noticeOf(report: ErrorReport): Record<string, unknown> {
    const backtrace = stackFrames
      .parse(report.stack)
      .filter((f) => f.file !== undefined)
      .map((f): NoticeFrame => ({
        file: f.file ?? '',
        ...(f.line === undefined ? {} : { line: f.line }),
        ...(f.column === undefined ? {} : { column: f.column }),
        ...(f.function === undefined ? {} : { function: f.function }),
      }));
    return {
      errors: [{ type: report.name, message: report.message, backtrace }],
      context: {
        notifier: { name: 'leyyo', version: systemInfo.version ?? 'unknown', url: NOTIFIER_URL },
        environment: this._environment ?? report.environment,
        severity: report.isServerError || report.isDeveloperError ? 'error' : 'warning',
        component: report.service,
        hostname: report.pod,
        ...(report.serviceVersion === undefined ? {} : { version: report.serviceVersion }),
        language: `Node.js/${process.versions.node}`,
        os: process.platform,
      },
      environment: {
        error_status: report.status,
        ...(report.correlationId === undefined ? {} : { correlation_id: report.correlationId }),
        ...(report.traceId === undefined || report.spanId === undefined
          ? {}
          : { trace_id: report.traceId, span_id: report.spanId }),
        ...(report.contextKind === undefined ? {} : { ctx_kind: report.contextKind }),
        ...(report.isDeveloperError ? { leyyo_developer_error: true } : {}),
        ...(report.answeredAs === undefined ? {} : { leyyo_answered_as: report.answeredAs }),
        ...(Object.keys(report.attributes).length === 0 ? {} : { call: report.attributes }),
        ...(report.items === undefined ? {} : { items: report.items }),
      },
      session: {},
      params: report.params,
    };
  }
}
