import { Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPerson, Needs } from '../auth/auth.guard.js';
import type { Person } from '../auth/auth.service.js';
import { Parse } from '../common/parse.js';
import { proposalStatus } from '../db/schema.js';
import { ProposalsService } from './proposals.service.js';

const Approval = z.object({ fingerprint: z.string().length(64) });
const Rejection = z.object({ note: z.string().trim().min(1, 'Say why, so the agent and your team know.').max(500) });
const Filter = z.object({ status: z.enum(proposalStatus.enumValues).optional() });

@Controller('api/proposals')
export class ProposalsController {
  constructor(@Inject(ProposalsService) private readonly proposals: ProposalsService) {}

  @Get()
  list(@Query(new Parse(Filter)) filter: z.infer<typeof Filter>) {
    return this.proposals.list(filter.status);
  }

  @Get(':id')
  get(@CurrentPerson() person: Person, @Param('id', ParseIntPipe) id: number) {
    return this.proposals.get(person, id);
  }

  @Needs('SUPPORT') @Post(':id/approve') @HttpCode(200)
  approve(@CurrentPerson() person: Person, @Param('id', ParseIntPipe) id: number,
    @Body(new Parse(Approval)) body: z.infer<typeof Approval>) {
    return this.proposals.approve(person, id, body.fingerprint);
  }

  @Needs('SUPPORT') @Post(':id/reject') @HttpCode(200)
  reject(@CurrentPerson() person: Person, @Param('id', ParseIntPipe) id: number,
    @Body(new Parse(Rejection)) body: z.infer<typeof Rejection>) {
    return this.proposals.reject(person, id, body.note);
  }
}
