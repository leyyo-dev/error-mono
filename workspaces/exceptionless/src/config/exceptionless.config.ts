import { Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The Exceptionless target of the error reports (`@leyyo/error`), read from
 * `ERROR_EXCEPTIONLESS_*`: the driver prefix under the area of the error reports, like
 * `BROKER_KAFKA_*`. A self-hosted server takes the same events: its address goes into
 * `ERROR_EXCEPTIONLESS_SERVER_URL`. Without an API key nothing goes to Exceptionless.
 */
@Config(FQN, { prefix: 'ERROR_EXCEPTIONLESS' })
export class ExceptionlessConfig {
  /**
   * `ERROR_EXCEPTIONLESS_API_KEY`: the API key of the project, sent as `Authorization: Bearer
   * ...`; without it `ExceptionlessHost` sends nothing and the SDK is never loaded.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  apiKey: string | undefined;
  /**
   * `ERROR_EXCEPTIONLESS_SERVER_URL`: the address the events go to; the collector of
   * Exceptionless (`https://collector.exceptionless.io`) by default, the address of a self-hosted
   * server otherwise (`https://exceptionless.example.com`).
   */
  @Field('leyyo.core.PlainText')
  serverUrl = 'https://collector.exceptionless.io';
  /**
   * `ERROR_EXCEPTIONLESS_ENVIRONMENT`: the environment of the events, one of their tags;
   * `DEPLOY_ENV` without it.
   */
  @Field('leyyo.core.PlainText | undefined')
  environment: string | undefined;
  /**
   * `ERROR_EXCEPTIONLESS_INSECURE_REASON`: the exception from the transport policy of
   * `@leyyo/core` for a server URL over plain `http://` off loopback (a self-hosted server inside
   * the cluster), with its reason; without it such an address is refused at start.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
}
