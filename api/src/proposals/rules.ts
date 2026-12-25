import { dollars } from '../common/money.js';
import type { Order, Policy, Role } from '../db/schema.js';

/**
 * The shop's rules, as one plain function: no database, no clock, no AI.
 * Nothing the agent writes (a reason, a customer's message) is an input here, so no wording can change the result.
 */
export type Facts = {
  kind: 'REFUND' | 'CANCELLATION';
  amountCents: number;
  order: Pick<Order, 'status' | 'totalCents' | 'placedAt'>;
  refundedCents: number;
  /** Refunds that went through without a person in the last 24 hours, for the whole shop. */
  automaticTodayCents: number;
  now: Date;
};

export type Verdict =
  | { outcome: 'BLOCKED'; notes: string[] }
  | { outcome: 'NEEDS_PERSON'; requiredRole: Role; notes: string[] }
  | { outcome: 'AUTOMATIC'; notes: string[] };

const DAY = 86_400_000;

export function judge(facts: Facts, policy: Policy): Verdict {
  const { kind, amountCents, order, refundedCents, now } = facts;
  const left = order.totalCents - refundedCents;
  const blocked: string[] = [];

  if (order.status === 'UNPAID') blocked.push('The order has not been paid.');
  if (order.status === 'CANCELLED') blocked.push('The order is already cancelled.');
  if (kind === 'CANCELLATION' && (order.status === 'SHIPPED' || order.status === 'DELIVERED')) {
    blocked.push('The order has already been shipped, so it cannot be cancelled.');
  }
  // An order that was refunded in full can still be cancelled, so that it is not shipped.
  const least = kind === 'CANCELLATION' ? 0 : 1;
  if (!Number.isInteger(amountCents) || amountCents < least) blocked.push('There is nothing to refund.');
  if (amountCents > left) blocked.push(`Only ${dollars(left)} of this order is left to refund.`);
  if (now.getTime() - order.placedAt.getTime() > policy.refundWindowDays * DAY) {
    blocked.push(`The order is older than the ${policy.refundWindowDays}-day refund window.`);
  }
  if (blocked.length) return { outcome: 'BLOCKED', notes: blocked };

  // Judged on the order's total, so a large refund cannot be cut into small ones that need nobody.
  const orderTotal = refundedCents + amountCents;
  const notes: string[] = [];
  if (refundedCents) notes.push(`${dollars(refundedCents)} of this order was refunded before.`);

  if (kind === 'REFUND' && orderTotal <= policy.autoApproveCents) {
    if (facts.automaticTodayCents + amountCents <= policy.autoDailyCents) {
      return {
        outcome: 'AUTOMATIC',
        notes: [...notes, `Refunds up to ${dollars(policy.autoApproveCents)} per order need no approval.`],
      };
    }
    notes.push(`The daily limit of ${dollars(policy.autoDailyCents)} for refunds without approval is reached.`);
  }

  const requiredRole: Role =
    orderTotal <= policy.supportLimitCents ? 'SUPPORT' : orderTotal <= policy.managerLimitCents ? 'MANAGER' : 'ADMIN';
  if (kind === 'CANCELLATION') notes.push('Cancellations always need a person.');
  if (requiredRole === 'MANAGER') notes.push(`Above ${dollars(policy.supportLimitCents)}: a manager must decide.`);
  if (requiredRole === 'ADMIN') notes.push(`Above ${dollars(policy.managerLimitCents)}: an admin must decide.`);
  if (!notes.length) notes.push(`Above ${dollars(policy.autoApproveCents)}: a person must decide.`);
  return { outcome: 'NEEDS_PERSON', requiredRole, notes };
}
