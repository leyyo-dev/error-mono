import {
  CommonConfig,
  config,
  Injectable,
  OnBootstrap,
  systemInfo,
  transportPolicy,
} from '@leyyo/core';
import { ErrorReportHost } from '@leyyo/error';
import { SentryConfig } from './config/sentry.config.ts';
import { SentryTarget, type SentryTargetOptions } from './sentry-target.ts';

/**
 * Puts the error reports of `@leyyo/error` into the lifecycle with Sentry as their
 * target: when the application starts with `ERROR_SENTRY_DSN`, the SDK is loaded and the errors the
 * core hands to `errorReportHook` are reported (the error that ends every call, the uncaught ones,
 * a failed start). The stop of `ErrorReportHost` sends the events
 * left, once, within `ERROR_FLUSH_TIMEOUT_MS`.
 */
@Injectable()
export class SentryHost extends ErrorReportHost {
  /**
   * Starts the reports to Sentry, unless `ERROR_SENTRY_DSN` is unset. Nothing connects here.
   * @throws {DeveloperError} `leyyo.core.transport.refused` for a plain `http://` DSN off loopback
   * without `ERROR_SENTRY_INSECURE_REASON`, `leyyo.core.transport.no-reason` for one with a blank reason
   * in `staging` or `production`.
   */
  @OnBootstrap()
  async start(): Promise<void> {
    const settings = config.get(SentryConfig);
    if (settings.dsn === undefined || settings.dsn === '') {
      return;
    }
    await this.open(this.optionsOf(settings.dsn));
  }

  /**
   * Starts the reports to Sentry with the options given (a test's transport); `start` calls it with
   * those of `SentryConfig`.
   */
  async open(options: SentryTargetOptions): Promise<void> {
    const settings = config.get(SentryConfig);
    // The DSN carries the project's key: off loopback it goes over https (common-1660).
    transportPolicy.check({
      kind: 'sentry',
      name: 'events',
      address: options.dsn,
      tls: /^https:/i.test(options.dsn) ? 'verified' : 'none',
      hasCredentials: true,
      insecure: settings.insecure,
      setting: 'ERROR_SENTRY_DSN, or ERROR_SENTRY_INSECURE_REASON',
    });
    this.use(await SentryTarget.create(options));
  }

  /** The options of the target from `SentryConfig`, `CommonConfig` and `systemInfo`. */
  optionsOf(dsn: string): SentryTargetOptions {
    const settings = config.get(SentryConfig);
    const service = systemInfo.serviceName ?? systemInfo.name;
    const release =
      settings.release ??
      (service === undefined || systemInfo.version === undefined
        ? undefined
        : `${service}@${systemInfo.version}`);
    return {
      dsn,
      environment: settings.environment ?? config.get(CommonConfig).deployEnv,
      ...(release === undefined ? {} : { release }),
      serverName: systemInfo.instance,
    };
  }
}
