import { Body, Controller, Get, Inject, Param, ParseIntPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPerson, Needs } from '../auth/auth.guard.js';
import type { Person } from '../auth/auth.service.js';
import { Parse } from '../common/parse.js';
import { AgentService } from './agent.service.js';
import { CostsService } from './costs.service.js';

const Message = z.object({ text: z.string().trim().min(1).max(2_000) });

/** Viewers cannot use the agent: a small refund it proposes goes through without another person. */
@Controller('api/agent')
export class AgentController {
  constructor(@Inject(AgentService) private readonly agent: AgentService, @Inject(CostsService) private readonly costs: CostsService) {}

  @Get('costs')
  overview() {
    return this.costs.overview();
  }

  @Needs('SUPPORT') @Get('conversations')
  list(@CurrentPerson() person: Person) {
    return this.agent.list(person);
  }

  @Needs('SUPPORT') @Get('conversations/:id')
  get(@CurrentPerson() person: Person, @Param('id', ParseIntPipe) id: number) {
    return this.agent.get(person, id);
  }

  @Needs('SUPPORT') @Post('conversations')
  start(@CurrentPerson() person: Person, @Body(new Parse(Message)) body: z.infer<typeof Message>) {
    return this.agent.start(person, body.text);
  }

  @Needs('SUPPORT') @Post('conversations/:id/messages')
  send(@CurrentPerson() person: Person, @Param('id', ParseIntPipe) id: number, @Body(new Parse(Message)) body: z.infer<typeof Message>) {
    return this.agent.send(person, id, body.text);
  }
}
