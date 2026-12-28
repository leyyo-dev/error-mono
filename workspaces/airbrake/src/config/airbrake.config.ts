import { Config, Field, Secret, TransportInsecureConfig } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The Airbrake target of the error reports (`@leyyo/error`), read from `ERROR_AIRBRAKE_*`: the
 * driver prefix under the area of the error reports, like `BROKER_KAFKA_*`. A self-hosted Errbit
 * takes the same notice API: its address goes into `ERROR_AIRBRAKE_HOST`, the API key of its app
 * into `ERROR_AIRBRAKE_PROJECT_KEY`. Without a project key nothing goes to Airbrake.
 */
@Config(FQN, { prefix: 'ERROR_AIRBRAKE' })
export class AirbrakeConfig {
  /**
   * `ERROR_AIRBRAKE_HOST`: the address the notices go to; Airbrake's own
   * (`https://api.airbrake.io`) by default, the address of an Errbit otherwise
   * (`https://errbit.example.com`).
   */
  @Field('leyyo.core.PlainText')
  host = 'https://api.airbrake.io';
  /**
   * `ERROR_AIRBRAKE_PROJECT_ID`: the id of the project, a part of the notice address. An Errbit
   * finds its app by the key and takes any id (`1`).
   */
  @Field('leyyo.core.PlainText | undefined')
  projectId: string | undefined;
  /**
   * `ERROR_AIRBRAKE_PROJECT_KEY`: the key of the project (the API key of the app in Errbit), sent
   * as `Authorization: Bearer ...`; without it `AirbrakeHost` sends nothing.
   */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  projectKey: string | undefined;
  /**
   * `ERROR_AIRBRAKE_ENVIRONMENT`: the environment of the notices; `DEPLOY_ENV` without it.
   */
  @Field('leyyo.core.PlainText | undefined')
  environment: string | undefined;
  /**
   * `ERROR_AIRBRAKE_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core` for
   * a host over plain `http://` off loopback (an Errbit inside the cluster), with its reason;
   * without it such an address is refused at start.
   */
  @Field(TransportInsecureConfig)
  insecure!: TransportInsecureConfig;
}
