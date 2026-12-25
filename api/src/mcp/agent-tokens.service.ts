import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { requirePerson } from '../auth/access.js';
import type { Person } from '../auth/auth.service.js';
import { newSecret, sha256 } from '../common/secrets.js';
import { DB, type Db } from '../db/database.module.js';
import { agentTokens } from '../db/schema.js';
import type { Agent } from '../proposals/proposals.service.js';

@Injectable()
export class AgentTokensService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  /** The token itself is shown once and never stored. */
  async create(person: Person, name: string) {
    const token = newSecret('cs_agent_');
    return this.db.transaction(async (tx) => {
      await requirePerson(tx, person.id, 'ADMIN');
      const [row] = await tx.insert(agentTokens).values({ name, tokenHash: sha256(token), createdBy: person.id }).returning();
      await this.audit.record(tx, person.email, 'agent_token_created', { tokenId: row.id, name });
      return { id: row.id, name, token };
    });
  }

  list() {
    return this.db.select({
      id: agentTokens.id, name: agentTokens.name, createdAt: agentTokens.createdAt, lastUsedAt: agentTokens.lastUsedAt,
      revokedAt: agentTokens.revokedAt,
    }).from(agentTokens).where(eq(agentTokens.builtIn, false)).orderBy(desc(agentTokens.id));
  }

  async revoke(person: Person, id: number) {
    await this.db.transaction(async (tx) => {
      await requirePerson(tx, person.id, 'ADMIN');
      const [row] = await tx.update(agentTokens).set({ revokedAt: new Date() })
        .where(and(eq(agentTokens.id, id), eq(agentTokens.builtIn, false), isNull(agentTokens.revokedAt))).returning();
      if (!row) throw new NotFoundException('There is no such active token.');
      await this.audit.record(tx, person.email, 'agent_token_revoked', { tokenId: id, name: row.name });
    });
  }

  async resolve(token: string): Promise<Agent | null> {
    const [row] = await this.db.update(agentTokens).set({ lastUsedAt: new Date() })
      .where(and(eq(agentTokens.tokenHash, sha256(token)), eq(agentTokens.builtIn, false), isNull(agentTokens.revokedAt)))
      .returning({ id: agentTokens.id, name: agentTokens.name });
    return row ?? null;
  }
}
