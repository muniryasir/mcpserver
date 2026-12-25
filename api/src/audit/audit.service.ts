import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { sha256 } from '../common/secrets.js';
import { DB, type Db, type Tx } from '../db/database.module.js';
import { auditLog, refunds } from '../db/schema.js';

const GENESIS = '0'.repeat(64);
const AUDIT_LOCK = 7_301_001;

/** The same text for the same content, whatever order the keys come back from the database in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

type Entry = Omit<typeof auditLog.$inferSelect, 'hash'>;

const hashOf = (e: Entry) =>
  sha256(canonical([e.seq, e.at.toISOString(), e.actor, e.action, e.proposalId, e.detail, e.prevHash]));

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes inside the caller's transaction, so an action and its log entry are saved together or not at all. */
  async record(tx: Tx, actor: string, action: string, detail: Record<string, unknown> = {}, proposalId: number | null = null) {
    await tx.execute(sql`select pg_advisory_xact_lock(${AUDIT_LOCK})`);
    const [last] = await tx.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
    const entry = {
      seq: (last?.seq ?? 0) + 1, at: new Date(), actor, action, proposalId, detail, prevHash: last?.hash ?? GENESIS,
    };
    await tx.insert(auditLog).values({ ...entry, hash: hashOf(entry) });
  }

  async list(before?: number, limit = 50) {
    return this.db.select().from(auditLog)
      .where(before ? lt(auditLog.seq, before) : undefined)
      .orderBy(desc(auditLog.seq)).limit(limit);
  }

  forProposal(proposalId: number) {
    return this.db.select().from(auditLog).where(eq(auditLog.proposalId, proposalId)).orderBy(asc(auditLog.seq));
  }

  /**
   * Recomputes the whole chain: a changed, inserted or removed entry breaks it at that point. Removing the newest entries
   * breaks nothing, so every refund must also have its entry. Whoever controls the whole database can still rewrite
   * everything, which only a copy of the last hash kept elsewhere reveals.
   */
  async verify(): Promise<{ intact: boolean; entries: number; lastHash: string; brokenAt?: number; missingFor?: number }> {
    let prev = GENESIS;
    let seq = 0;
    for (;;) {
      const page = await this.db.select().from(auditLog).where(gt(auditLog.seq, seq)).orderBy(asc(auditLog.seq)).limit(500);
      if (!page.length) {
        const [missing] = await this.db.select({ id: refunds.proposalId }).from(refunds).leftJoin(auditLog, and(
          eq(auditLog.proposalId, refunds.proposalId), eq(auditLog.action, 'proposal_executed'),
          sql`(${auditLog.detail}->>'amountCents')::int = ${refunds.amountCents}`)).where(isNull(auditLog.seq)).limit(1);
        return missing ? { intact: false, entries: seq, lastHash: prev, missingFor: missing.id } : { intact: true, entries: seq, lastHash: prev };
      }
      for (const { hash, ...entry } of page) {
        if (entry.seq !== seq + 1 || entry.prevHash !== prev || hashOf(entry) !== hash) {
          return { intact: false, entries: seq, lastHash: prev, brokenAt: seq + 1 };
        }
        prev = hash;
        seq = entry.seq;
      }
    }
  }
}
