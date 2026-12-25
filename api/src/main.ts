import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { config } from './config.js';

const app = await NestFactory.create(AppModule);
app.use(cookieParser());
app.enableShutdownHooks();
await app.listen(config.port, config.host);
console.log(`Countersign is running on http://${config.host}:${config.port} (MCP endpoint: /mcp)`);
