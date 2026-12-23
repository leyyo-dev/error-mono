import { CommonConfig, config, DeveloperError, Injectable, OnBootstrap } from '@leyyo/core';
import { ErrorReportHost } from '@leyyo/error';
import { AirbrakeConfig } from './config/airbrake.config.ts';
import { AirbrakeTarget, type AirbrakeTargetOptions } from './airbrake-target.ts';

/**
 * Puts the error reports of `@leyyo/error` into the lifecycle with Airbrake (or an Errbit) as
 * their target: when the application starts with `ERROR_AIRBRAKE_PROJECT_KEY`, the errors the core
 * hands to `errorReportHook` are sent as notices (the error that ends every call, the uncaught
 * ones, a failed start). The application attaches an http-client provider of `@leyyo/http`. The
 * stop of `ErrorReportHost` sends the reports left, once, within `ERROR_FLUSH_TIMEOUT_MS`.
 */
@Injectable()
export class AirbrakeHost extends ErrorReportHost {
  /**
   * Starts the reports to Airbrake, unless `ERROR_AIRBRAKE_PROJECT_KEY` is unset. Nothing
   * connects here.
   * @throws {DeveloperError} `leyyo.error.airbrake.no-project-id` for a key without
   * `ERROR_AIRBRAKE_PROJECT_ID`; `leyyo.core.transport.refused` for a plain `http://` host off
   * loopback without `ERROR_AIRBRAKE_INSECURE_REASON`.
   */
  @OnBootstrap()
  start(): Promise<void> {
    const projectKey = config.get(AirbrakeConfig).projectKey;
    if (projectKey === undefined || projectKey === '') {
      return Promise.resolve();
    }
    this.open(this.optionsOf(projectKey));
    return Promise.resolve();
  }

  /**
   * Starts the reports to Airbrake with the options given; `start` calls it with those of
   * `AirbrakeConfig`.
   * @throws {DeveloperError} `leyyo.error.airbrake.no-project-id`, `leyyo.core.transport.refused`.
   */
  open(options: AirbrakeTargetOptions): void {
    if (options.projectId === '') {
      throw new DeveloperError(
        'leyyo.error.airbrake.no-project-id',
        'Airbrake has a project key and no project id',
        {
          hint: 'The id of the project is a part of the address the notices go to.',
          fix: 'Set ERROR_AIRBRAKE_PROJECT_ID (any id, such as 1, for an Errbit).',
        },
      );
    }
    this.use(new AirbrakeTarget(options));
  }

  /** The options of the target from `AirbrakeConfig` and `CommonConfig`. */
  optionsOf(projectKey: string): AirbrakeTargetOptions {
    const settings = config.get(AirbrakeConfig);
    return {
      host: settings.host,
      projectId: settings.projectId ?? '',
      projectKey,
      environment: settings.environment ?? config.get(CommonConfig).deployEnv,
      ...(settings.insecure.reason === undefined ? {} : { insecure: settings.insecure }),
    };
  }
}
