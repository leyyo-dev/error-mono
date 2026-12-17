import { CommonConfig, config, DeveloperError, Injectable, OnBootstrap } from '@leyyo/core';
import { ErrorReportHost } from '@leyyo/error';
import { ElasticConfig } from './config/elastic.config.ts';
import { ElasticTarget, type ElasticTargetOptions } from './elastic-target.ts';

/**
 * Puts the error reports of `@leyyo/error` into the lifecycle with Elastic APM as their target:
 * when the application starts with `ERROR_ELASTIC_SERVER_URL`, the errors the core hands to
 * `errorReportHook` are sent to the APM Server (the error that ends every call, the uncaught ones,
 * a failed start). The application attaches an http-client provider of `@leyyo/http`. The stop of
 * `ErrorReportHost` sends the reports left, once, within `ERROR_FLUSH_TIMEOUT_MS`.
 */
@Injectable()
export class ElasticHost extends ErrorReportHost {
  /**
   * Starts the reports to Elastic APM, unless `ERROR_ELASTIC_SERVER_URL` is unset. Nothing
   * connects here.
   * @throws {DeveloperError} `leyyo.error.elastic.two-credentials` for both a secret token and an
   * API key; `leyyo.core.transport.refused` for a plain `http://` address off loopback without
   * `ERROR_ELASTIC_INSECURE_REASON`.
   */
  @OnBootstrap()
  start(): Promise<void> {
    const serverUrl = config.get(ElasticConfig).serverUrl;
    if (serverUrl === undefined || serverUrl === '') {
      return Promise.resolve();
    }
    this.open(this.optionsOf(serverUrl));
    return Promise.resolve();
  }

  /**
   * Starts the reports to Elastic APM with the options given; `start` calls it with those of
   * `ElasticConfig`.
   * @throws {DeveloperError} `leyyo.error.elastic.two-credentials`, `leyyo.core.transport.refused`.
   */
  open(options: ElasticTargetOptions): void {
    if (options.secretToken !== undefined && options.apiKey !== undefined) {
      throw new DeveloperError(
        'leyyo.error.elastic.two-credentials',
        'Elastic APM takes a secret token or an API key, not both',
        {
          hint: 'The APM Server reads one Authorization header: Bearer for the secret token, ApiKey for an API key.',
          fix: 'Leave out ERROR_ELASTIC_SECRET_TOKEN or ERROR_ELASTIC_API_KEY.',
        },
      );
    }
    this.use(new ElasticTarget(options));
  }

  /** The options of the target from `ElasticConfig` and `CommonConfig`. */
  optionsOf(serverUrl: string): ElasticTargetOptions {
    const settings = config.get(ElasticConfig);
    return {
      serverUrl,
      ...(settings.secretToken === undefined ? {} : { secretToken: settings.secretToken }),
      ...(settings.apiKey === undefined ? {} : { apiKey: settings.apiKey }),
      environment: settings.environment ?? config.get(CommonConfig).deployEnv,
      ...(settings.insecure.reason === undefined ? {} : { insecure: settings.insecure }),
    };
  }
}
