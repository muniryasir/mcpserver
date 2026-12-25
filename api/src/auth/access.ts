import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/database.module.js';
import { agentTokens, users, type Role } from '../db/schema.js';
import { atLeast } from './roles.js';

/**
 * Whether somebody was allowed a moment ago does not matter, only whether they are now. Inside a transaction, the row
 * stays locked until the end, so an account closed or a token revoked at the same time counts either before or after.
 * Lock order everywhere: policy, users and tokens, proposals, orders, and the action log last.
 */
export async function requirePerson(tx: Tx | Db, id: number, needed: Role) {
  const [user] = await tx.select().from(users).where(and(eq(users.id, id), eq(users.active, true))).for('share');
  if (!user) throw new UnauthorizedException('This account is closed.');
  if (!atLeast(user.role, needed)) throw new ForbiddenException('Your role does not allow this.');
  return user;
}

export async function requireAgent(tx: Tx | Db, agent: { id: number; requestedBy?: { id: number } }) {
  const [token] = await tx.select({ id: agentTokens.id }).from(agentTokens)
    .where(and(eq(agentTokens.id, agent.id), isNull(agentTokens.revokedAt))).for('share');
  if (!token) throw new UnauthorizedException('This agent token was revoked.');
  if (agent.requestedBy) await requirePerson(tx, agent.requestedBy.id, 'SUPPORT');
}
