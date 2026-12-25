/**
 * The same MCP server for a client on this computer, such as the Claude desktop app.
 * stdout carries the protocol, so nothing else may be written to it.
 */
import { NestFactory } from '@nestjs/core';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { AppModule } from '../app.module.js';
import { AgentTokensService } from './agent-tokens.service.js';
import { McpServerFactory } from './mcp-server.factory.js';

const token = process.env.AGENT_TOKEN;
const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
const agent = token ? await app.get(AgentTokensService).resolve(token) : null;
if (!agent) {
  console.error('Set AGENT_TOKEN to a valid agent token.');
  await app.close();
  process.exit(1);
}

let closing = false;
const stop = async () => {
  if (closing) return;
  closing = true;
  await app.close();
  process.exit(0);
};

const factory = app.get(McpServerFactory);
serveStdio(() => {
  const server = factory.build(agent);
  server.server.onclose = () => void stop();
  return server;
});
process.stdin.on('end', () => void stop());
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
console.error(`Countersign is ready for the agent "${agent.name}".`);
