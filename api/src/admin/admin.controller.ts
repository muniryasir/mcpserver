import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { CurrentPerson, Needs } from '../auth/auth.guard.js';
import { Password } from '../auth/auth.controller.js';
import type { Person } from '../auth/auth.service.js';
import { Id, Parse } from '../common/parse.js';
import { role } from '../db/schema.js';
import { AgentTokensService } from '../mcp/agent-tokens.service.js';
import { AdminService } from './admin.service.js';

const cents = z.number().int().min(0).max(100_000_000);
const PolicyChange = z.object({
  version: z.number().int(),
  autoApproveCents: cents, autoDailyCents: cents, supportLimitCents: cents, managerLimitCents: cents,
  refundWindowDays: z.number().int().min(1).max(3650), proposalHours: z.number().int().min(1).max(720),
  secondPerson: z.boolean(),
  agentDailyBudgetCents: z.number().int().min(0).max(100_000),
}).refine((p) => p.autoApproveCents <= p.supportLimitCents && p.supportLimitCents <= p.managerLimitCents,
  'The limits must rise from "without approval" to support to manager.');
const NewPassword = z.object({ password: Password });
const NewUser = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()), name: z.string().trim().min(1).max(100),
  role: z.enum(role.enumValues), password: Password,
});
const UserChange = z.object({ role: z.enum(role.enumValues).optional(), active: z.boolean().optional() });
const NewToken = z.object({ name: z.string().trim().min(1).max(60) });
const Page = z.object({ before: z.coerce.number().int().positive().optional() });

@Controller('api')
export class AdminController {
  constructor(
    @Inject(AdminService) private readonly admin: AdminService,
    @Inject(AgentTokensService) private readonly tokens: AgentTokensService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get('log')
  log(@Query(new Parse(Page)) page: z.infer<typeof Page>) {
    return this.audit.list(page.before);
  }

  @Get('log/check')
  checkLog() {
    return this.audit.verify();
  }

  @Needs('ADMIN') @Put('policy')
  setPolicy(@CurrentPerson() person: Person, @Body(new Parse(PolicyChange)) body: z.infer<typeof PolicyChange>) {
    return this.admin.setPolicy(person, body);
  }

  @Needs('ADMIN') @Get('users')
  users() {
    return this.admin.listUsers();
  }

  @Needs('ADMIN') @Post('users')
  addUser(@CurrentPerson() person: Person, @Body(new Parse(NewUser)) body: z.infer<typeof NewUser>) {
    return this.admin.addUser(person, body);
  }

  @Needs('ADMIN') @Patch('users/:id')
  changeUser(@CurrentPerson() person: Person, @Param('id', Id) id: number,
    @Body(new Parse(UserChange)) body: z.infer<typeof UserChange>) {
    return this.admin.changeUser(person, id, body);
  }

  @Needs('ADMIN') @Post('users/:id/password') @HttpCode(204)
  resetPassword(@CurrentPerson() person: Person, @Param('id', Id) id: number, @Body(new Parse(NewPassword)) body: z.infer<typeof NewPassword>) {
    return this.admin.resetPassword(person, id, body.password);
  }

  @Needs('ADMIN') @Get('agent-tokens')
  listTokens() {
    return this.tokens.list();
  }

  @Needs('ADMIN') @Post('agent-tokens')
  createToken(@CurrentPerson() person: Person, @Body(new Parse(NewToken)) body: z.infer<typeof NewToken>) {
    return this.tokens.create(person, body.name);
  }

  @Needs('ADMIN') @Delete('agent-tokens/:id') @HttpCode(204)
  revokeToken(@CurrentPerson() person: Person, @Param('id', Id) id: number) {
    return this.tokens.revoke(person, id);
  }
}
