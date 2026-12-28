import { randomBytes } from 'node:crypto';
import { logger, systemInfo, type TransportInsecure } from '@leyyo/core';
import { stackFrames, type ErrorReport, type ErrorReportTarget } from '@leyyo/error';
import { HttpClient } from '@leyyo/http';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('ElasticTarget'));

/** The path of the intake API of the APM Server (version 2). */
const INTAKE_PATH = 'intake/v2/events';
/** The time one send may take. */
const SEND_TIMEOUT_MS = 10_000;
/** The characters a service name of Elastic APM takes; the others become `_`. */
const NOT_IN_SERVICE_NAME = /[^a-zA-Z0-9 _-]/g;

/** The options of the Elastic target; the host fills them from `ElasticConfig`. */
export interface ElasticTargetOptions {
  /** The address of the APM Server. */
  readonly serverUrl: string;
  /** The secret token, sent as `Authorization: Bearer ...`. */
  readonly secretToken?: string;
  /** An API key, sent as `Authorization: ApiKey ...`. */
  readonly apiKey?: string;
  /** The environment of the errors; the report's own (`DEPLOY_ENV`) without it. */
  readonly environment?: string;
  /** The exception from the transport policy for a plain `http://` address off loopback. */
  readonly insecure?: TransportInsecure;
}

/** A frame of the intake API. */
interface IntakeFrame {
  readonly filename: string;
  readonly abs_path: string;
  readonly lineno?: number;
  readonly colno?: number;
  readonly function?: string;
  readonly library_frame: boolean;
}

/**
 * The error reports sent to Elastic APM through the intake API of the APM Server (`POST
 * /intake/v2/events`, NDJSON: the metadata, then the error), over `HttpClient` of `@leyyo/http`;
 * the application attaches an http-client provider (`@leyyo/http-fetch`). Not the Elastic agent
 * (`elastic-apm-node`): it starts itself globally and instruments the process, the libraries and
 * the calls, while a target only sends the masked reports. Each report is one request in the
 * background; `flush` waits for those under way.
 */
export class ElasticTarget implements ErrorReportTarget {
  readonly name = 'elastic';
  private readonly _client: HttpClient;
  private readonly _environment: string | undefined;
  private readonly _pending = new Set<Promise<void>>();
  private _isClosed = false;

  /**
   * Makes the client of the APM Server; nothing connects here, the first report does.
   * @throws {DeveloperError} `leyyo.core.transport.refused` for a plain `http://` address off
   * loopback without `insecure`.
   */
  constructor(options: ElasticTargetOptions) {
    const authorization =
      options.apiKey !== undefined
        ? `ApiKey ${options.apiKey}`
        : options.secretToken === undefined
          ? undefined
          : `Bearer ${options.secretToken}`;
    this._client = new HttpClient({
      name: 'elastic-apm',
      baseUrl: options.serverUrl,
      // A third party: no correlation id, no baggage; only its own credentials.
      shouldSendCorrelationId: false,
      shouldPropagate: false,
      timeoutMs: SEND_TIMEOUT_MS,
      // The APM Server's own schemes (`Bearer` of its secret token, `ApiKey`), not a token of ours.
      ...(authorization === undefined ? {} : { signer: () => ({ authorization }) }),
      ...(options.insecure === undefined ? {} : { insecure: options.insecure }),
    });
    this._environment = options.environment;
  }

  /** Hands one report over; the request goes in the background, its failure is logged. */
  send(report: ErrorReport): void {
    if (this._isClosed) {
      return;
    }
    const body = `${JSON.stringify(this._metadataOf(report))}\n${JSON.stringify({ error: this._errorOf(report) })}\n`;
    const sent = this._client
      .post(INTAKE_PATH, body, {
        headers: { 'Content-Type': 'application/x-ndjson' },
        retry: false,
        // A signal of its own: without one the request takes the signal of the call it is made
        // in, and the call whose error it reports has ended, so the request would be canceled.
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      .then(
        () => undefined,
        (e: unknown) => {
          log.warn('an error report was not taken by Elastic APM', e);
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

  /** The metadata of the request: the service, its environment and the instance. */
  private _metadataOf(report: ErrorReport): Record<string, unknown> {
    return {
      metadata: {
        service: {
          name: report.service.replace(NOT_IN_SERVICE_NAME, '_'),
          ...(report.serviceVersion === undefined ? {} : { version: report.serviceVersion }),
          environment: this._environment ?? report.environment,
          agent: { name: 'leyyo', version: systemInfo.version ?? 'unknown' },
          node: { configured_name: report.pod },
          language: { name: 'javascript' },
          runtime: { name: 'node', version: process.versions.node },
        },
      },
    };
  }

  /** The error of the intake API: the exception, the call's trace and context, masked. */
  private _errorOf(report: ErrorReport): Record<string, unknown> {
    const frames = stackFrames
      .parse(report.stack)
      .filter((f) => f.file !== undefined)
      .map((f): IntakeFrame => ({
        filename: f.file ?? '',
        abs_path: f.file ?? '',
        ...(f.line === undefined ? {} : { lineno: f.line }),
        ...(f.column === undefined ? {} : { colno: f.column }),
        ...(f.function === undefined ? {} : { function: f.function }),
        library_frame: f.isLibrary,
      }));
    const culprit = frames.find((f) => !f.library_frame);
    return {
      id: randomBytes(16).toString('hex'),
      // Microseconds since the epoch.
      timestamp: Date.parse(report.at) * 1000,
      ...(report.traceId === undefined || report.spanId === undefined
        ? {}
        : { trace_id: report.traceId, parent_id: report.spanId }),
      ...(culprit === undefined
        ? {}
        : { culprit: `${culprit.function ?? '<anonymous>'} (${culprit.filename})` }),
      exception: {
        type: report.name,
        message: report.message,
        handled: true,
        ...(frames.length === 0 ? {} : { stacktrace: frames }),
      },
      context: {
        tags: {
          error_status: report.status,
          level: report.isServerError || report.isDeveloperError ? 'error' : 'warning',
          ...(report.correlationId === undefined ? {} : { correlation_id: report.correlationId }),
          ...(report.contextKind === undefined ? {} : { ctx_kind: report.contextKind }),
          ...(report.isDeveloperError ? { leyyo_developer_error: true } : {}),
          ...(report.answeredAs === undefined ? {} : { leyyo_answered_as: report.answeredAs }),
        },
        custom: {
          params: report.params,
          ...(report.items === undefined ? {} : { items: report.items }),
          ...(Object.keys(report.attributes).length === 0 ? {} : { call: report.attributes }),
        },
      },
    };
  }
}
