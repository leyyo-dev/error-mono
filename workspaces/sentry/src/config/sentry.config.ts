import { Alias, Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The Sentry target of the error reports (`@leyyo/error`), read from `ERROR_SENTRY_*`: the driver
 * prefix under the area of the error reports, like `BROKER_KAFKA_*`. The environment and the
 * release also take the names the Sentry SDKs read (`SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`); the DSN
 * does not, since a secret never moves through an alias. Without a DSN nothing goes to Sentry.
 */
@Config(FQN, { prefix: 'ERROR_SENTRY' })
export class SentryConfig {
  /**
   * `ERROR_SENTRY_DSN`: the project's address with its key; without it `SentryHost` sends nothing and
   * the SDK is never loaded.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  dsn: string | undefined;
  /**
   * `ERROR_SENTRY_ENVIRONMENT` (or `SENTRY_ENVIRONMENT`): the environment of the events;
   * `DEPLOY_ENV` without it.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Alias('SENTRY_ENVIRONMENT')
  environment: string | undefined;
  /**
   * `ERROR_SENTRY_RELEASE` (or `SENTRY_RELEASE`): the release of the events;
   * `{serviceName}@{version}` of the package.json without it.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Alias('SENTRY_RELEASE')
  release: string | undefined;
  /**
   * `ERROR_SENTRY_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core` for a DSN
   * over plain `http://` off loopback (a self-hosted Sentry), with its reason; without it such a DSN
   * is refused at start.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
}
