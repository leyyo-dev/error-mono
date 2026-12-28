import { Alias, Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The Elastic APM target of the error reports (`@leyyo/error`), read from `ERROR_ELASTIC_*`: the
 * driver prefix under the area of the error reports, like `BROKER_KAFKA_*`. The address and the
 * environment also take the names the Elastic agents read (`ELASTIC_APM_SERVER_URL`,
 * `ELASTIC_APM_ENVIRONMENT`); the secret token and the API key do not, since a secret never moves
 * through an alias. Without a server URL nothing goes to Elastic.
 */
@Config(FQN, { prefix: 'ERROR_ELASTIC' })
export class ElasticConfig {
  /**
   * `ERROR_ELASTIC_SERVER_URL` (or `ELASTIC_APM_SERVER_URL`): the address of the APM Server
   * (`https://apm.example.com:8200`); without it `ElasticHost` sends nothing.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Alias('ELASTIC_APM_SERVER_URL')
  serverUrl: string | undefined;
  /**
   * `ERROR_ELASTIC_SECRET_TOKEN`: the secret token of the APM Server, sent as
   * `Authorization: Bearer ...`; not together with `ERROR_ELASTIC_API_KEY`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  secretToken: string | undefined;
  /**
   * `ERROR_ELASTIC_API_KEY`: an API key of Elasticsearch (the Base64 of `id:key`), sent as
   * `Authorization: ApiKey ...`; not together with `ERROR_ELASTIC_SECRET_TOKEN`.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  apiKey: string | undefined;
  /**
   * `ERROR_ELASTIC_ENVIRONMENT` (or `ELASTIC_APM_ENVIRONMENT`): the environment of the errors;
   * `DEPLOY_ENV` without it.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Alias('ELASTIC_APM_ENVIRONMENT')
  environment: string | undefined;
  /**
   * `ERROR_ELASTIC_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core` for
   * a server URL over plain `http://` off loopback, with its reason; without it such an address is
   * refused at start.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
}
