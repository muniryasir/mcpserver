import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { config } from './config.js';

/** The built Angular app. Without it, only the API and the MCP endpoint are served. */
const web = join(import.meta.dirname, '../../web/dist/countersign/browser');
const hasWeb = existsSync(join(web, 'index.html'));

const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.use(helmet({
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.secureCookies ? [] : null } },
  strictTransportSecurity: config.secureCookies,
}));
app.use(cookieParser());
if (hasWeb) {
  app.useStaticAssets(web);
  // Addresses such as /orders/1042 belong to the Angular app.
  app.use((request: Request, response: Response, next: NextFunction) => {
    const page = request.method === 'GET' && !/^\/(api|mcp)(\/|$)/.test(request.path) && request.accepts('html');
    if (page) response.sendFile(join(web, 'index.html'));
    else next();
  });
}
app.enableShutdownHooks();
await app.listen(config.port, config.host);
console.log(`Countersign is running on http://${config.host}:${config.port} (MCP endpoint: /mcp)`);
if (!hasWeb) console.log('The screens are not built yet: run "npm run build" in web.');
