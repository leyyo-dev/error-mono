import { config, Injectable, OnShutdown, type HookCall } from '@leyyo/core';
import { ErrorReportsConfig } from './config/error-reports.config.ts';
import type { ErrorReportTarget } from './error-report-target.ts';
import { errorReports } from './error-reports.ts';

/** Share of the shutdown hook's time the last flush may take, so the hook never runs out. */
const FLUSH_SHARE_OF_HOOK = 0.9;

/**
 * Puts the error reports into the lifecycle for any target: `use(target)` sends the reports there
 * and listens to `errorReportHook` of `@leyyo/core` (the error that ends every call, wherever it
 * was thrown, the uncaught errors and a failed start); when the application stops,
 * the reports left are sent once, within `ERROR_FLUSH_TIMEOUT_MS`. The host of a target
 * (`SentryHost` of `@leyyo/error-sentry`) extends it.
 */
@Injectable()
export class ErrorReportHost {
  /** Sends the reports to `target` and listens to the core's hook; a later call replaces it. */
  use(target: ErrorReportTarget): void {
    errorReports.use(target);
  }

  /**
   * Sends the reports left and lets the target go, within `ERROR_FLUSH_TIMEOUT_MS` and the
   * hook's own time; a target that does not answer costs the reports left, never the stop (a
   * warning says so). Nothing without a target, so a second host flushes nothing twice.
   * @param call The shutdown hook's call; its time limit caps the last flush.
   */
  @OnShutdown()
  async stop(call?: HookCall): Promise<void> {
    const timeoutMs = config.isLoaded
      ? config.get(ErrorReportsConfig).flushTimeoutMs
      : new ErrorReportsConfig().flushTimeoutMs;
    const limitMs =
      call === undefined
        ? timeoutMs
        : Math.min(timeoutMs, Math.floor(call.timeoutMs * FLUSH_SHARE_OF_HOOK));
    await errorReports.close(limitMs);
  }
}
