import type * as SentryNode from '@sentry/node';
import type { Event, NodeClient, NodeOptions, StackFrame } from '@sentry/node';
import type { ErrorReport, ErrorReportTarget } from '@leyyo/error';

/** The options of the Sentry target; the host fills them from `SentryConfig`. */
export interface SentryTargetOptions {
  readonly dsn: string;
  readonly environment: string;
  readonly release?: string;
  /** The name of the instance on the events; the pod. */
  readonly serverName?: string;
  /** The transport of the events: a test's fake; the SDK's own HTTP transport otherwise. */
  readonly transport?: NodeOptions['transport'];
}

/** What the target takes from the SDK, loaded once. */
type SentrySdk = typeof SentryNode;

/**
 * The error reports sent to Sentry: one event per report, through a client of its own. The SDK
 * (`@sentry/node`) is loaded only here, on the first `create`; no global `Sentry.init`, no
 * integration and no instrumentation, so it never touches the traces of `@leyyo/app-otel`, the
 * process's handlers or the calls. With no integration the SDK collects nothing of its own (no
 * request, header, cookie or user): what goes is the masked report.
 */
export class SentryTarget implements ErrorReportTarget {
  readonly name = 'sentry';
  private readonly _client: NodeClient;
  private readonly _sdk: SentrySdk;

  private constructor(sdk: SentrySdk, client: NodeClient) {
    this._sdk = sdk;
    this._client = client;
  }

  /** Loads the SDK and makes the client. Nothing connects here; the first event does. */
  static async create(options: SentryTargetOptions): Promise<SentryTarget> {
    const sdk = await import('@sentry/node');
    const client = new sdk.NodeClient({
      dsn: options.dsn,
      environment: options.environment,
      ...(options.release === undefined ? {} : { release: options.release }),
      ...(options.serverName === undefined ? {} : { serverName: options.serverName }),
      transport: options.transport ?? sdk.makeNodeTransport,
      stackParser: sdk.defaultStackParser,
      integrations: [],
      sendClientReports: false,
    });
    client.init();
    return new SentryTarget(sdk, client);
  }

  /**
   *
   */
  send(report: ErrorReport): void {
    const scope = new this._sdk.Scope();
    scope.setTags({
      'error.status': report.status,
      'leyyo.service': report.service,
      'leyyo.pod': report.pod,
      ...(report.correlationId === undefined ? {} : { correlation_id: report.correlationId }),
      ...(report.contextKind === undefined ? {} : { 'ctx.kind': report.contextKind }),
      ...(report.isDeveloperError ? { 'leyyo.developer_error': true } : {}),
      ...(report.answeredAs === undefined ? {} : { 'leyyo.answered_as': report.answeredAs }),
    });
    scope.setExtras({
      params: report.params,
      ...(report.items === undefined ? {} : { items: report.items }),
    });
    if (Object.keys(report.attributes).length > 0) {
      scope.setContext('call', { ...report.attributes });
    }
    const frames: StackFrame[] =
      report.stack === undefined ? [] : this._sdk.defaultStackParser(report.stack);
    const event: Event = {
      level: report.isServerError || report.isDeveloperError ? 'error' : 'warning',
      timestamp: Date.parse(report.at) / 1000,
      exception: {
        values: [
          {
            type: report.name,
            value: report.message,
            ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
            mechanism: { type: 'leyyo', handled: true },
          },
        ],
      },
      // The trace of the call, so the event opens next to its spans.
      ...(report.traceId === undefined || report.spanId === undefined
        ? {}
        : { contexts: { trace: { trace_id: report.traceId, span_id: report.spanId } } }),
    };
    this._client.captureEvent(event, undefined, scope);
  }

  /**
   *
   */
  async flush(timeoutMs: number): Promise<boolean> {
    return this._client.flush(timeoutMs);
  }

  /**
   *
   */
  async close(timeoutMs: number): Promise<boolean> {
    return this._client.close(timeoutMs);
  }
}
