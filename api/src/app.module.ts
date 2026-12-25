import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminController } from './admin/admin.controller.js';
import { AdminService } from './admin/admin.service.js';
import { AgentController } from './agent/agent.controller.js';
import { AgentService } from './agent/agent.service.js';
import { CostsService } from './agent/costs.service.js';
import { chooseModel, MODEL } from './agent/model.js';
import { AuditService } from './audit/audit.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { DatabaseModule } from './db/database.module.js';
import { AgentTokensService } from './mcp/agent-tokens.service.js';
import { McpServerFactory } from './mcp/mcp-server.factory.js';
import { McpController } from './mcp/mcp.controller.js';
import { ProposalsController } from './proposals/proposals.controller.js';
import { ProposalsService } from './proposals/proposals.service.js';
import { ShopController } from './shop/shop.controller.js';
import { ShopService } from './shop/shop.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController, ShopController, ProposalsController, AdminController, McpController, AgentController],
  providers: [
    AuditService, AuthService, ShopService, ProposalsService, AgentTokensService, McpServerFactory, AdminService,
    AgentService, CostsService, { provide: MODEL, useFactory: chooseModel },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
