import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const id = () => integer('id').primaryKey().generatedAlwaysAsIdentity();

export const role = pgEnum('role', ['VIEWER', 'SUPPORT', 'MANAGER', 'ADMIN']);
export const orderStatus = pgEnum('order_status', ['UNPAID', 'PAID', 'SHIPPED', 'DELIVERED', 'CANCELLED']);
export const proposalKind = pgEnum('proposal_kind', ['REFUND', 'CANCELLATION']);
export const proposalStatus = pgEnum('proposal_status', [
  'PENDING', 'EXECUTED', 'REJECTED', 'BLOCKED', 'EXPIRED', 'FAILED',
]);

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: role('role').notNull(),
  active: boolean('active').notNull().default(true),
  /** Set when an admin chose the password: the person must pick their own before anything else. */
  mustChangePassword: boolean('must_change_password').notNull().default(false),
});

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id),
  expiresAt: at('expires_at').notNull(),
});

export const agentTokens = pgTable('agent_tokens', {
  id: id(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: at('created_at').notNull().defaultNow(),
  lastUsedAt: at('last_used_at'),
  revokedAt: at('revoked_at'),
  /** The agent inside this app. It has no token, so nobody can sign in as it. */
  builtIn: boolean('built_in').notNull().default(false),
});

export const customers = pgTable('customers', {
  id: id(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
});

/** All money is in US cents. */
export const orders = pgTable('orders', {
  id: integer('id').primaryKey(),
  customerId: integer('customer_id').notNull().references(() => customers.id),
  status: orderStatus('status').notNull(),
  totalCents: integer('total_cents').notNull(),
  placedAt: at('placed_at').notNull(),
}, (t) => [index().on(t.customerId), check('order_total_positive', sql`${t.totalCents} > 0`)]);

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: integer('order_id').notNull().references(() => orders.id),
  name: text('name').notNull(),
  quantity: integer('quantity').notNull(),
  priceCents: integer('price_cents').notNull(),
}, (t) => [index().on(t.orderId)]);

export const tickets = pgTable('tickets', {
  id: id(),
  customerId: integer('customer_id').notNull().references(() => customers.id),
  orderId: integer('order_id').references(() => orders.id),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  createdAt: at('created_at').notNull(),
});

/** One row: this app serves one shop. The row is also the lock that puts money decisions in a queue. */
export const policy = pgTable('policy', {
  id: integer('id').primaryKey().default(1),
  /** Goes up with every change, so that an old settings page cannot undo a newer one. */
  version: integer('version').notNull().default(1),
  autoApproveCents: integer('auto_approve_cents').notNull().default(2_500),
  autoDailyCents: integer('auto_daily_cents').notNull().default(20_000),
  supportLimitCents: integer('support_limit_cents').notNull().default(20_000),
  managerLimitCents: integer('manager_limit_cents').notNull().default(200_000),
  refundWindowDays: integer('refund_window_days').notNull().default(30),
  proposalHours: integer('proposal_hours').notNull().default(48),
  /** The person who asked the built-in agent for something may not approve it. */
  secondPerson: boolean('second_person').notNull().default(false),
  agentDailyBudgetCents: integer('agent_daily_budget_cents').notNull().default(100),
}, (t) => [
  check('policy_single_row', sql`${t.id} = 1`),
  check('policy_order', sql`0 <= ${t.autoApproveCents} and ${t.autoApproveCents} <= ${t.supportLimitCents} and ${t.supportLimitCents} <= ${t.managerLimitCents}`),
]);

export const proposals = pgTable('proposals', {
  id: id(),
  kind: proposalKind('kind').notNull(),
  status: proposalStatus('status').notNull(),
  orderId: integer('order_id').notNull().references(() => orders.id),
  ticketId: integer('ticket_id').references(() => tickets.id),
  amountCents: integer('amount_cents').notNull(),
  reason: text('reason').notNull(),
  agentTokenId: integer('agent_token_id').notNull().references(() => agentTokens.id),
  /** Who told the built-in agent to do this. Empty for outside agents. */
  requestedBy: integer('requested_by').references(() => users.id),
  requestKey: text('request_key').notNull(),
  requiredRole: role('required_role'),
  /** What the rules said, in plain words, at the time of the proposal. */
  notes: jsonb('notes').$type<string[]>().notNull(),
  createdAt: at('created_at').notNull(),
  expiresAt: at('expires_at').notNull(),
  automatic: boolean('automatic').notNull().default(false),
  decidedBy: integer('decided_by').references(() => users.id),
  decidedAt: at('decided_at'),
  decisionNote: text('decision_note'),
}, (t) => [
  uniqueIndex('proposal_request_key').on(t.agentTokenId, t.requestKey),
  uniqueIndex('one_pending_per_order').on(t.orderId).where(sql`${t.status} = 'PENDING'`),
  index().on(t.status),
]);

export const refunds = pgTable('refunds', {
  id: id(),
  orderId: integer('order_id').notNull().references(() => orders.id),
  proposalId: integer('proposal_id').notNull().unique().references(() => proposals.id),
  amountCents: integer('amount_cents').notNull(),
  createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.orderId), check('refund_positive', sql`${t.amountCents} > 0`)]);

export const auditLog = pgTable('audit_log', {
  seq: bigint('seq', { mode: 'number' }).primaryKey(),
  at: at('at').notNull(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  proposalId: integer('proposal_id'),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull(),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
}, (t) => [index().on(t.proposalId)]);

export const conversations = pgTable('conversations', {
  id: id(),
  userId: integer('user_id').notNull().references(() => users.id),
  title: text('title').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  /** Set while the agent works. In the past, it means a run that never finished. */
  busyUntil: at('busy_until'),
}, (t) => [index().on(t.userId)]);

export const messages = pgTable('messages', {
  id: id(),
  conversationId: integer('conversation_id').notNull().references(() => conversations.id),
  /** `tool` holds tool results. `notice` is for the person and is never sent to the model. */
  role: text('role').$type<'user' | 'assistant' | 'tool' | 'notice'>().notNull(),
  content: jsonb('content').$type<MessageParam['content'] & unknown[]>().notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [index().on(t.conversationId)]);

/** One row per call to the model. Costs are in millionths of a US dollar. */
export const modelCalls = pgTable('model_calls', {
  id: id(),
  conversationId: integer('conversation_id').notNull().references(() => conversations.id),
  userId: integer('user_id').notNull().references(() => users.id),
  model: text('model').notNull(),
  /** Demo mode: nothing was paid. */
  simulated: boolean('simulated').notNull(),
  settled: boolean('settled').notNull().default(false),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
  createdAt: at('created_at').notNull(),
}, (t) => [index().on(t.createdAt)]);

export type Role = (typeof role.enumValues)[number];
export type User = typeof users.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type Policy = typeof policy.$inferSelect;
export type Proposal = typeof proposals.$inferSelect;
