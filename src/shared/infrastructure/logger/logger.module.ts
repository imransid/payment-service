import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';
import { buildPinoHttpOptions } from './pino-options.js';

/** pino for the whole app: request logs, Nest's own logs and ours, all in one format. */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        pinoHttp: buildPinoHttpOptions(config.log),
      }),
    }),
  ],
})
export class AppLoggerModule {}
