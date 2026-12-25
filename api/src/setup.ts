import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { config } from './config.js';

/** Create the app with this, so that only JSON is accepted: a plain web form cannot send that to another site. */
export const appOptions = { bodyParser: false } as const;

/** What the server and the tests have in common. */
export function setUp(app: NestExpressApplication) {
  app.set('trust proxy', config.proxies);
  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.secureCookies ? [] : null } },
    strictTransportSecurity: config.secureCookies,
  }));
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '200kb' });
  app.enableShutdownHooks();
}
