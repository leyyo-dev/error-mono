import {
  CommonConfig,
  config,
  DeveloperError,
  Injectable,
  OnBootstrap,
  transportPolicy,
} from '@leyyo/core';
import { ErrorReportHost } from '@leyyo/error';
import { ExceptionlessConfig } from './config/exceptionless.config.ts';
import { ExceptionlessTarget, type ExceptionlessTargetOptions } from './exceptionless-target.ts';

/** The shortest API key the SDK takes; with a shorter one it drops every event without a word. */
const MIN_API_KEY_LENGTH = 10;

/**
 * Puts the error reports of `@leyyo/error` into the lifecycle with Exceptionless as their target:
 * when the application starts with `ERROR_EXCEPTIONLESS_API_KEY`, the SDK is loaded and the errors
 * the core hands to `errorReportHook` are reported (the error that ends every call, the uncaught
 * ones, a failed start). The stop of `ErrorReportHost` sends the events left, once, within
 * `ERROR_FLUSH_TIMEOUT_MS`.
 */
@Injectable()
export class ExceptionlessHost extends ErrorReportHost {
  /**
   * Starts the reports to Exceptionless, unless `ERROR_EXCEPTIONLESS_API_KEY` is unset. Nothing
   * connects here.
   * @throws {DeveloperError} `leyyo.error.exceptionless.short-api-key` for a key the SDK would
   * not take; `leyyo.core.transport.refused` for a plain `http://` server URL off loopback
   * without `ERROR_EXCEPTIONLESS_INSECURE_REASON`.
   */
  @OnBootstrap()
  async start(): Promise<void> {
    const apiKey = config.get(ExceptionlessConfig).apiKey;
    if (apiKey === undefined || apiKey === '') {
      return;
    }
    await this.open(this.optionsOf(apiKey));
  }

  /**
   * Starts the reports to Exceptionless with the options given; `start` calls it with those of
   * `ExceptionlessConfig`.
   * @throws {DeveloperError} `leyyo.error.exceptionless.short-api-key`,
   * `leyyo.core.transport.refused`.
   */
  async open(options: ExceptionlessTargetOptions): Promise<void> {
    if (options.apiKey.length < MIN_API_KEY_LENGTH) {
      throw new DeveloperError(
        'leyyo.error.exceptionless.short-api-key',
        'The API key of Exceptionless is shorter than the keys it gives',
        {
          hint: 'The SDK takes a key of 10 characters or more and drops every event without one.',
          fix: 'Set ERROR_EXCEPTIONLESS_API_KEY to the API key of the project.',
        },
      );
    }
    // The events carry the project's key: off loopback they go over https (common-1660).
    transportPolicy.check({
      kind: 'exceptionless',
      name: 'events',
      address: options.serverUrl,
      tls: /^https:/i.test(options.serverUrl) ? 'verified' : 'none',
      hasCredentials: true,
      insecure: config.get(ExceptionlessConfig).insecure,
      setting: 'ERROR_EXCEPTIONLESS_SERVER_URL, or ERROR_EXCEPTIONLESS_INSECURE_REASON',
    });
    this.use(await ExceptionlessTarget.create(options));
  }

  /** The options of the target from `ExceptionlessConfig` and `CommonConfig`. */
  optionsOf(apiKey: string): ExceptionlessTargetOptions {
    const settings = config.get(ExceptionlessConfig);
    return {
      apiKey,
      serverUrl: settings.serverUrl,
      environment: settings.environment ?? config.get(CommonConfig).deployEnv,
    };
  }
}
