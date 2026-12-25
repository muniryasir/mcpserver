import { judge, type Facts } from '../src/proposals/rules.js';

const policy = {
  id: 1, version: 1, autoApproveCents: 2_500, autoDailyCents: 20_000, supportLimitCents: 20_000, managerLimitCents: 200_000,
  refundWindowDays: 30, proposalHours: 48, agentDailyBudgetCents: 100, secondPerson: false,
};
const now = new Date('2026-12-25T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const facts = (change: Partial<Facts> = {}, order: Partial<Facts['order']> = {}): Facts => ({
  kind: 'REFUND', amountCents: 1_000, refundedCents: 0, automaticTodayCents: 0, now, ...change,
  order: { status: 'DELIVERED', totalCents: 500_000, placedAt: daysAgo(5), ...order },
});

describe('the rules', () => {
  it.each([
    [2_500, 'AUTOMATIC', undefined],
    [2_501, 'NEEDS_PERSON', 'SUPPORT'],
    [20_000, 'NEEDS_PERSON', 'SUPPORT'],
    [20_001, 'NEEDS_PERSON', 'MANAGER'],
    [200_000, 'NEEDS_PERSON', 'MANAGER'],
    [200_001, 'NEEDS_PERSON', 'ADMIN'],
    [500_000, 'NEEDS_PERSON', 'ADMIN'],
    [500_001, 'BLOCKED', undefined],
  ])('sends %i cents to %s %s', (amountCents, outcome, requiredRole) => {
    const verdict = judge(facts({ amountCents }), policy);
    expect(verdict.outcome).toBe(outcome);
    expect('requiredRole' in verdict ? verdict.requiredRole : undefined).toBe(requiredRole);
  });

  it('counts earlier refunds, so a large refund cannot be split into small ones', () => {
    expect(judge(facts({ refundedCents: 2_000 }), policy)).toMatchObject({ outcome: 'NEEDS_PERSON', requiredRole: 'SUPPORT' });
    expect(judge(facts({ refundedCents: 199_500 }), policy)).toMatchObject({ requiredRole: 'ADMIN' });
  });

  it('asks a person once the daily limit is used up', () => {
    expect(judge(facts({ automaticTodayCents: 19_000 }), policy).outcome).toBe('AUTOMATIC');
    expect(judge(facts({ automaticTodayCents: 19_001 }), policy).outcome).toBe('NEEDS_PERSON');
  });

  it('keeps the refund window', () => {
    expect(judge(facts({}, { placedAt: daysAgo(30) }), policy).outcome).toBe('AUTOMATIC');
    expect(judge(facts({}, { placedAt: daysAgo(31) }), policy).outcome).toBe('BLOCKED');
  });

  it.each(['UNPAID', 'CANCELLED'] as const)('blocks refunds on %s orders', (status) => {
    expect(judge(facts({}, { status }), policy).outcome).toBe('BLOCKED');
  });

  it.each([0, -5, 1.5, Number.NaN])('blocks the amount %s', (amountCents) => {
    expect(judge(facts({ amountCents }), policy).outcome).toBe('BLOCKED');
  });

  it('never cancels without a person, and never after shipping', () => {
    const cancel = { kind: 'CANCELLATION', amountCents: 1_000 } as const;
    expect(judge(facts(cancel, { status: 'PAID', totalCents: 1_000 }), policy)).toMatchObject({ requiredRole: 'SUPPORT' });
    expect(judge(facts(cancel, { status: 'SHIPPED', totalCents: 1_000 }), policy).outcome).toBe('BLOCKED');
  });
});
