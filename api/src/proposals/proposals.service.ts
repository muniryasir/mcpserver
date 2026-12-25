import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AuditService } from '../audit/audit.service.js';
import { requireAgent, requirePerson } from '../auth/access.js';
import type { Person } from '../auth/auth.service.js';
import { atLeast } from '../auth/roles.js';
import { sha256 } from '../common/secrets.js';
import { DB, type Db, type Tx } from '../db/database.module.js';
import {
  agentTokens, customers, orders, policy, proposals, refunds, tickets, users, type Order, type Policy, type Proposal,
} from '../db/schema.js';
import { judge } from './rules.js';

const requester = alias(users, 'requester');

export type Agent = { id: number; name: string; requestedBy?: Person };
export type ProposalRequest = {
  kind: Proposal['kind'];
  orderId: number;
  /** Left out for a cancellation: the server works out what is left to refund. */
  amountCents?: number;
  reason: string;
  ticketId?: number;
  requestKey: string;
};

/** Ties an approval to exactly what the person saw on the screen. */
export const fingerprint = (p: Pick<Proposal, 'id' | 'kind' | 'orderId' | 'amountCents' | 'reason'>) =>
  sha256(JSON.stringify([p.id, p.kind, p.orderId, p.amountCents, p.reason]));

@Injectable()
export class ProposalsService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  async propose(agent: Agent, request: ProposalRequest): Promise<Proposal> {
    await this.expireOld();
    return this.db.transaction(async (tx) => {
      const rules = await this.lockPolicy(tx);
      await requireAgent(tx, agent);

      const [earlier] = await tx.select().from(proposals)
        .where(and(eq(proposals.agentTokenId, agent.id), eq(proposals.requestKey, request.requestKey)));
      if (earlier) {
        const same = earlier.kind === request.kind && earlier.orderId === request.orderId
          && (request.amountCents === undefined || earlier.amountCents === request.amountCents);
        if (same) return earlier;
        throw new ConflictException('This request key was already used for a different proposal.');
      }

      const order = await this.lockOrder(tx, request.orderId);
      if (request.ticketId !== undefined) {
        const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, request.ticketId));
        if (!ticket || ticket.customerId !== order.customerId) {
          throw new ConflictException('That ticket does not belong to the customer of this order.');
        }
      }
      const [waiting] = await tx.select({ id: proposals.id }).from(proposals)
        .where(and(eq(proposals.orderId, order.id), eq(proposals.status, 'PENDING')));
      if (waiting) throw new ConflictException(`Proposal ${waiting.id} for this order is still waiting for a decision.`);

      const refundedCents = await this.refunded(tx, order.id);
      const amountCents = request.kind === 'CANCELLATION' ? order.totalCents - refundedCents : request.amountCents ?? 0;
      const now = new Date();
      const verdict = judge({
        kind: request.kind, amountCents, order, refundedCents, now, automaticTodayCents: await this.automaticToday(tx, now),
      }, rules);

      const [proposal] = await tx.insert(proposals).values({
        kind: request.kind, orderId: order.id, ticketId: request.ticketId ?? null, amountCents, reason: request.reason,
        agentTokenId: agent.id, requestedBy: agent.requestedBy?.id ?? null, requestKey: request.requestKey, notes: verdict.notes, createdAt: now,
        expiresAt: new Date(now.getTime() + rules.proposalHours * 3_600_000),
        status: verdict.outcome === 'BLOCKED' ? 'BLOCKED' : 'PENDING',
        requiredRole: verdict.outcome === 'NEEDS_PERSON' ? verdict.requiredRole : null,
      }).returning();
      const actor = `agent:${agent.name}`;
      await this.audit.record(tx, actor, verdict.outcome === 'BLOCKED' ? 'proposal_blocked' : 'proposal_created', {
        kind: proposal.kind, orderId: order.id, amountCents, reason: proposal.reason, notes: verdict.notes,
        requestedBy: agent.requestedBy?.email,
      }, proposal.id);

      return verdict.outcome === 'AUTOMATIC' ? this.execute(tx, proposal, 'policy', { automatic: true }) : proposal;
    });
  }

  async approve(person: Person, id: number, seen: string): Promise<Proposal> {
    await this.expireOld();
    return this.db.transaction(async (tx) => {
      const rules = await this.lockPolicy(tx);
      const { role } = await requirePerson(tx, person.id, 'SUPPORT');
      const proposal = await this.lockPending(tx, id);
      if (seen !== fingerprint(proposal)) throw new ConflictException('This is not the proposal you were shown. Reload the page.');

      if (rules.secondPerson && proposal.requestedBy === person.id) {
        throw new ForbiddenException('You asked the agent for this, so somebody else must approve it.');
      }
      // Judged again now: the order, earlier refunds or the policy may have changed since the proposal.
      const order = await this.lockOrder(tx, proposal.orderId);
      const refundedCents = await this.refunded(tx, order.id);
      const verdict = judge({
        kind: proposal.kind, amountCents: proposal.amountCents, order, refundedCents, now: new Date(), automaticTodayCents: 0,
      }, rules);
      const moved = proposal.kind === 'CANCELLATION' && proposal.amountCents !== order.totalCents - refundedCents;
      const needed = verdict.outcome === 'NEEDS_PERSON' ? verdict.requiredRole : 'SUPPORT';
      if (!atLeast(role, needed)) throw new ForbiddenException(`This needs the role ${needed} or higher.`);

      if (verdict.outcome === 'BLOCKED' || moved) {
        const note = verdict.outcome === 'BLOCKED' ? verdict.notes.join(' ') : 'The amount left on the order has changed.';
        const [failed] = await tx.update(proposals)
          .set({ status: 'FAILED', decidedBy: person.id, decidedAt: new Date(), decisionNote: note })
          .where(eq(proposals.id, id)).returning();
        await this.audit.record(tx, person.email, 'approval_failed', { note }, id);
        return failed;
      }
      await this.audit.record(tx, person.email, 'proposal_approved', { fingerprint: seen, role }, id);
      return this.execute(tx, proposal, person.email, { decidedBy: person.id });
    });
  }

  async reject(person: Person, id: number, note: string): Promise<Proposal> {
    await this.expireOld();
    return this.db.transaction(async (tx) => {
      await this.lockPolicy(tx);
      await requirePerson(tx, person.id, 'SUPPORT');
      await this.lockPending(tx, id);
      const [rejected] = await tx.update(proposals)
        .set({ status: 'REJECTED', decidedBy: person.id, decidedAt: new Date(), decisionNote: note })
        .where(eq(proposals.id, id)).returning();
      await this.audit.record(tx, person.email, 'proposal_rejected', { note }, id);
      return rejected;
    });
  }

  /** Everything that waits, or the newest 100 of the rest. */
  async list(status?: Proposal['status'], limit = status === 'PENDING' ? 1_000 : 100) {
    await this.expireOld();
    const rows = await this.details().where(status ? eq(proposals.status, status) : undefined)
      .orderBy(desc(proposals.id)).limit(limit);
    return rows.map((r) => ({ ...r, fingerprint: fingerprint(r) }));
  }

  async get(person: Person, id: number) {
    await this.expireOld();
    const [row] = await this.details().where(eq(proposals.id, id));
    if (!row) throw new NotFoundException(`There is no proposal ${id}.`);
    const [{ secondPerson }] = await this.db.select().from(policy);
    return { ...row, needsSomebodyElse: secondPerson && row.requestedById === person.id, fingerprint: fingerprint(row), history: await this.audit.forProposal(id) };
  }

  /** An agent sees only what it proposed itself. */
  async getForAgent(agent: Agent, id: number): Promise<Proposal> {
    await this.expireOld();
    const [row] = await this.db.select().from(proposals)
      .where(and(eq(proposals.id, id), eq(proposals.agentTokenId, agent.id)));
    if (!row) throw new NotFoundException(`You have no proposal ${id}.`);
    return row;
  }

  private details() {
    return this.db.select({
      id: proposals.id, kind: proposals.kind, status: proposals.status, orderId: proposals.orderId,
      ticketId: proposals.ticketId, amountCents: proposals.amountCents, reason: proposals.reason,
      requiredRole: proposals.requiredRole, notes: proposals.notes, createdAt: proposals.createdAt,
      expiresAt: proposals.expiresAt, automatic: proposals.automatic, decidedAt: proposals.decidedAt,
      decisionNote: proposals.decisionNote, agent: agentTokens.name, decidedBy: users.name, customer: customers.name,
      requestedBy: requester.name, requestedById: proposals.requestedBy,
    }).from(proposals)
      .innerJoin(agentTokens, eq(agentTokens.id, proposals.agentTokenId))
      .innerJoin(orders, eq(orders.id, proposals.orderId))
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(users, eq(users.id, proposals.decidedBy))
      .leftJoin(requester, eq(requester.id, proposals.requestedBy))
      .$dynamic();
  }

  /** The only place where money moves. The refund's unique proposal id makes a second run impossible. */
  private async execute(tx: Tx, proposal: Proposal, actor: string, by: { automatic?: boolean; decidedBy?: number }) {
    const now = new Date();
    if (proposal.amountCents > 0) {
      await tx.insert(refunds).values({
        orderId: proposal.orderId, proposalId: proposal.id, amountCents: proposal.amountCents, createdAt: now,
      });
    }
    if (proposal.kind === 'CANCELLATION') {
      await tx.update(orders).set({ status: 'CANCELLED' }).where(eq(orders.id, proposal.orderId));
    }
    const [done] = await tx.update(proposals).set({ status: 'EXECUTED', decidedAt: now, ...by })
      .where(eq(proposals.id, proposal.id)).returning();
    await this.audit.record(tx, actor, 'proposal_executed', {
      kind: proposal.kind, orderId: proposal.orderId, amountCents: proposal.amountCents,
    }, proposal.id);
    return done;
  }

  private async expireOld() {
    await this.db.transaction(async (tx) => {
      const old = await tx.update(proposals).set({ status: 'EXPIRED' })
        .where(and(eq(proposals.status, 'PENDING'), lte(proposals.expiresAt, new Date()))).returning({ id: proposals.id });
      for (const { id } of old) await this.audit.record(tx, 'policy', 'proposal_expired', {}, id);
    });
  }

  private async lockPolicy(tx: Tx): Promise<Policy> {
    const [row] = await tx.select().from(policy).for('update');
    if (!row) throw new Error('The policy is missing. Run the migrations.');
    return row;
  }

  private async lockPending(tx: Tx, id: number): Promise<Proposal> {
    const [row] = await tx.select().from(proposals).where(eq(proposals.id, id)).for('update');
    if (!row) throw new NotFoundException(`There is no proposal ${id}.`);
    if (row.status !== 'PENDING') throw new ConflictException(`This proposal is already ${row.status.toLowerCase()}.`);
    if (row.expiresAt <= new Date()) throw new ConflictException('This proposal has expired.');
    return row;
  }

  private async lockOrder(tx: Tx, id: number): Promise<Order> {
    const [row] = await tx.select().from(orders).where(eq(orders.id, id)).for('update');
    if (!row) throw new NotFoundException(`There is no order ${id}.`);
    return row;
  }

  private async refunded(tx: Tx, orderId: number): Promise<number> {
    const [row] = await tx.select({ sum: sql<string>`coalesce(sum(${refunds.amountCents}), 0)` })
      .from(refunds).where(eq(refunds.orderId, orderId));
    return Number(row.sum);
  }

  private async automaticToday(tx: Tx, now: Date): Promise<number> {
    const [row] = await tx.select({ sum: sql<string>`coalesce(sum(${refunds.amountCents}), 0)` })
      .from(refunds).innerJoin(proposals, eq(proposals.id, refunds.proposalId))
      .where(and(eq(proposals.automatic, true), gt(refunds.createdAt, new Date(now.getTime() - 86_400_000))));
    return Number(row.sum);
  }
}
