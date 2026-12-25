import { All, Controller, Inject, type OnApplicationShutdown, Req, Res } from '@nestjs/common';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';
import { Open } from '../auth/auth.guard.js';
import { config } from '../config.js';
import type { Agent } from '../proposals/proposals.service.js';
import { AgentTokensService } from './agent-tokens.service.js';
import { McpServerFactory } from './mcp-server.factory.js';

@Controller('mcp')
export class McpController implements OnApplicationShutdown {
  private readonly handler;
  private readonly node;

  constructor(
    @Inject(McpServerFactory) factory: McpServerFactory,
    @Inject(AgentTokensService) private readonly tokens: AgentTokensService,
  ) {
    this.handler = createMcpHandler((context) => {
      const agent = context.authInfo?.extra?.agent as Agent | undefined;
      if (!agent) throw new Error('An MCP request reached the server without an agent.');
      return factory.build(agent);
    });
    this.node = toNodeHandler(this.handler);
  }

  @Open() @All()
  async serve(@Req() request: Request & { auth?: AuthInfo }, @Res() response: Response) {
    const origin = request.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) {
      response.status(403).json({ message: 'This origin is not allowed.' });
      return;
    }
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const agent = token ? await this.tokens.resolve(token) : null;
    if (!token || !agent) {
      response.status(401).set('WWW-Authenticate', 'Bearer').json({ message: 'A valid agent token is needed.' });
      return;
    }
    request.auth = { token, clientId: `agent-${agent.id}`, scopes: [], extra: { agent } };
    await this.node(request, response, request.body);
  }

  async onApplicationShutdown() {
    await this.handler.close();
  }
}
