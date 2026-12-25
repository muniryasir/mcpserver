export type Role = 'VIEWER' | 'SUPPORT' | 'MANAGER' | 'ADMIN';
export const ROLES: Role[] = ['VIEWER', 'SUPPORT', 'MANAGER', 'ADMIN'];
export const roleName: Record<Role, string> = { VIEWER: 'Viewer', SUPPORT: 'Support', MANAGER: 'Manager', ADMIN: 'Admin' };
export const atLeast = (role: Role, needed: Role) => ROLES.indexOf(role) >= ROLES.indexOf(needed);

export const signerName = (role: Role | null) =>
  role === 'ADMIN' ? 'an admin' : role === 'MANAGER' ? 'a manager' : 'the support team';

export type Person = { id: number; email: string; name: string; role: Role; mustChangePassword: boolean };
export type User = Omit<Person, 'mustChangePassword'> & { active: boolean };

export type Status = 'PENDING' | 'EXECUTED' | 'REJECTED' | 'BLOCKED' | 'EXPIRED' | 'FAILED';
export type Proposal = {
  id: number; kind: 'REFUND' | 'CANCELLATION'; status: Status; orderId: number; ticketId: number | null;
  amountCents: number; reason: string; requiredRole: Role | null; notes: string[]; createdAt: string; expiresAt: string;
  automatic: boolean; decidedAt: string | null; decisionNote: string | null; agent: string; requestedBy: string | null; decidedBy: string | null;
  customer: string; fingerprint: string;
};
export type LogEntry = {
  seq: number; at: string; actor: string; action: string; proposalId: number | null; detail: Record<string, unknown>;
};
export type LogCheck = { intact: boolean; entries: number; lastHash: string; brokenAt?: number; missingFor?: number };
export type ProposalDetail = Proposal & { history: LogEntry[]; needsSomebodyElse: boolean };

export type OrderStatus = 'UNPAID' | 'PAID' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';
export type Order = {
  id: number; status: OrderStatus; totalCents: number; refundedCents: number; placedAt: string; customer: string;
};
export type OrderDetail = Order & {
  items: { name: string; quantity: number; priceCents: number }[];
  refunds: { amountCents: number; createdAt: string; proposalId: number }[];
};
export type Ticket = { id: number; subject: string; message: string; orderId: number | null; customer: string; createdAt: string };
export type Policy = {
  autoApproveCents: number; autoDailyCents: number; supportLimitCents: number; managerLimitCents: number;
  refundWindowDays: number; proposalHours: number; agentDailyBudgetCents: number; secondPerson: boolean; version: number;
};
export type AgentToken = { id: number; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

export type ConversationItem =
  | { type: 'person' | 'agent' | 'notice'; text: string }
  | { type: 'step'; tool: string; about: string; problem: string | null; proposalId: number | null };
export type Conversation = { id: number; title: string; busy: boolean; items: ConversationItem[] };
export type ConversationTitle = { id: number; title: string; createdAt: string };

type Usage = { calls: number; inputTokens: number; outputTokens: number; costMicros: number };
export type Costs = {
  demo: boolean; model: string; price: { input: number; output: number }; budgetMicros: number; todayMicros: number;
  resetsAt: string; days: (Usage & { day: string })[]; people: (Usage & { name: string })[];
};

export const orderStatusName: Record<OrderStatus, string> = {
  UNPAID: 'Not paid', PAID: 'Paid, not shipped', SHIPPED: 'Shipped', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};

export function statusName(p: Pick<Proposal, 'status' | 'kind' | 'amountCents'>): string {
  switch (p.status) {
    case 'PENDING': return 'Waiting';
    case 'EXECUTED': return p.kind === 'REFUND' ? 'Refunded' : p.amountCents ? 'Cancelled and refunded' : 'Cancelled';
    case 'REJECTED': return 'Rejected';
    case 'BLOCKED': return 'Blocked by the rules';
    case 'EXPIRED': return 'Expired';
    case 'FAILED': return 'Not carried out';
  }
}

const ACTIONS: Record<string, string> = {
  signed_in: 'Signed in', proposal_created: 'Proposed', proposal_blocked: 'Proposal blocked by the rules',
  proposal_approved: 'Approved', proposal_executed: 'Carried out', proposal_rejected: 'Rejected',
  proposal_expired: 'Expired without a decision', approval_failed: 'Approved, but the order had changed',
  policy_changed: 'Limits changed', user_added: 'User added', user_changed: 'User changed',
  password_changed: 'Own password changed', password_reset: 'Password reset',
  agent_token_created: 'Agent token created', agent_token_revoked: 'Agent token revoked',
};
export const actionName = (action: string) => ACTIONS[action] ?? action.replaceAll('_', ' ');

export const actorName = (actor: string) =>
  actor === 'policy' ? 'The rules' : actor.startsWith('agent:') ? `Agent “${actor.slice(6)}”` : actor;

/** The server explains what went wrong in `message`: one text or a list. */
export function problemOf(error: unknown): string {
  const { status, error: body } = error as { status?: number; error?: { message?: string | string[] } };
  if (body?.message) return [body.message].flat().join(' ');
  return status === 0 || (status ?? 0) >= 500
    ? 'The server did not answer. Check that it is running, then try again.' : 'That did not work. Try again.';
}
