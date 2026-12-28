import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Which errors a service reports to its error tracker beside the mandatory ones (every error
 * answered with 5xx and every developer error), read from `ERROR_*`. The same for every
 * target: Sentry (`SentryTarget` of `@leyyo/error-sentry`) or another error server.
 */
@Config(FQN, { prefix: 'ERROR' })
export class ErrorReportsConfig {
  /**
   * `ERROR_INCLUDE`: the names of the other errors to report, separated by `;`: an FQN (or
   * a class name without one), a prefix ending with `.*` over whole parts (`company.invoice.*`), or
   * `*`; the rule of the logger levels (`LOG_LEVELS_RULES`), the most specific name deciding. The
   * central application replaces them over the hub while the service runs
   * (`hubAreas.errorReports(errorReports)` of `@leyyo/app-hub`).
   */
  @Field('List<leyyo.core.PlainText>')
  include: string[] = [];
  /**
   * `ERROR_EXCLUDE`: names left out of `ERROR_INCLUDE`, in the same form; on the
   * same name an exclusion wins. It never leaves out a mandatory error.
   */
  @Field('List<leyyo.core.PlainText>')
  exclude: string[] = [];
  /**
   * `ERROR_MAX_PER_SECOND`: the reports a pod sends at most per second (10 by default), so
   * an outage (a database down at 1 000 calls a second) never floods the tracker nor the network;
   * the reports past it are dropped and counted in one warning. `0` sets no limit.
   */
  @Field('leyyo.core.Integer')
  maxPerSecond = 10;
  /**
   * `ERROR_FLUSH_TIMEOUT_MS`: how long the last flush at the stop may take (2 seconds by
   * default, and never longer than nine tenths of the shutdown hook's own time); the reports left
   * after it are lost, the stop goes on. One setting for every target, so the reports are flushed
   * once, by the host that holds the target.
   */
  @Field('leyyo.core.Integer')
  flushTimeoutMs = 2000;
}
