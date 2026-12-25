/** Problems found by an independent review, and safeguards that had no test before it. */
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { CostsService } from '../src/agent/costs.service.js';
import { ClaudeModel, type Model } from '../src/agent/model.js';
import { auditLog, conversations, messages, orders, policy, proposals, refunds, sessions, users } from '../src/db/schema.js';
import { fingerprint } from '../src/proposals/proposals.service.js';
import { Agent, TestShop } from './helpers.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let shop: TestShop;
afterEach(() => shop.close());

/** Holds the policy row, so that everything that decides about money has to wait. */
async function whileWaiting(work: () => Promise<unknown>, meanwhile: () => Promise<unknown>) {
  let result: Promise<unknown> = Promise.resolve();
  await shop.db.transaction(async (tx) => {
    await tx.select().from(policy).for('update');
    result = work();
    await pause(300);
    await meanwhile();
  });
  return result as Promise<any>;
}

describe('access that ends counts at once', () => {
  beforeEach(async () => { shop = await TestShop.open(); });
  const sofia = eq(users.email, 'sofia@juniper.example');

  it('for a local client that is already running', async () => {
    const { id, token } = await shop.token('local');
    const client = new Client({ name: 'tests', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StdioClientTransport({
      command: 'node', args: ['dist/mcp/stdio.js'], env: { ...process.env as Record<string, string>, AGENT_TOKEN: token }, stderr: 'ignore',
    }));
    const agent = new Agent(client);
    try {
      expect((await agent.refund(1042, 1_000)).data.status).toBe('EXECUTED');
      await (await shop.as('ada')).delete(`/api/agent-tokens/${id}`).expect(204);
      expect((await agent.refund(1041, 1_000)).error).toMatch(/revoked/);
      expect((await agent.call('list_tickets')).error).toMatch(/revoked/);
    } finally {
      await client.close();
    }
    const wrong = new Client({ name: 'tests', version: '1' });
    await expect(wrong.connect(new StdioClientTransport({
      command: 'node', args: ['dist/mcp/stdio.js'], env: { ...process.env as Record<string, string>, AGENT_TOKEN: 'wrong' }, stderr: 'ignore',
    }))).rejects.toThrow();
  });

  it.each([
    ['closed', () => shop.db.update(users).set({ active: false }).where(sofia)],
    ['made a viewer', () => shop.db.update(users).set({ role: 'VIEWER' }).where(sofia)],
  ])('for an approval by an account that is %s while it waits', async (_, change) => {
    const { data } = await (await shop.mcp((await shop.token()).token)).refund(1042, 14_900);
    const browser = await shop.as('sofia');
    const seen = (await browser.get(`/api/proposals/${data.proposalId}`)).body.fingerprint;
    const result = await whileWaiting(async () => browser.post(`/api/proposals/${data.proposalId}/approve`).send({ fingerprint: seen }), change);
    expect([401, 403]).toContain(result.status);
    expect(await shop.db.select().from(refunds)).toHaveLength(0);
  });

  it('for a proposal that expires while the approval waits', async () => {
    const { data } = await (await shop.mcp((await shop.token()).token)).refund(1042, 14_900);
    const browser = await shop.as('sofia');
    const seen = (await browser.get(`/api/proposals/${data.proposalId}`)).body.fingerprint;
    const result = await whileWaiting(async () => browser.post(`/api/proposals/${data.proposalId}/approve`).send({ fingerprint: seen }),
      () => shop.db.update(proposals).set({ expiresAt: new Date() }));
    expect(result.status).toBe(409);
  });

  it('for a session that ran out', async () => {
    const browser = await shop.as('sofia');
    await shop.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) });
    await browser.get('/api/session').expect(401);
  });
});

it('stops the built-in agent when the account of its person is closed', async () => {
  let calls = 0;
  const model: Model = {
    name: 'test', simulated: true, price: { input: 0, output: 0 },
    reply: async () => {
      calls++;
      await shop.db.update(users).set({ active: false }).where(eq(users.email, 'sofia@juniper.example'));
      return { complete: true, inputTokens: 1, outputTokens: 1, content: [{
        type: 'tool_use', id: 'x', name: 'propose_refund', input: { orderId: 1041, amountCents: 1_800, reason: 'One mug arrived chipped.' },
      }] as any };
    },
  };
  shop = await TestShop.open(model);
  await (await shop.as('sofia')).post('/api/agent/conversations').send({ text: 'Go' }).expect(201);
  for (let i = 0; i < 100 && (await shop.db.select().from(conversations))[0].busyUntil; i++) await pause(30);
  expect(calls).toBe(1);
  expect(await shop.db.select().from(refunds)).toHaveLength(0);
});

describe('people and settings', () => {
  beforeEach(async () => { shop = await TestShop.open(); });

  it('an old settings page cannot undo a newer change', async () => {
    const ada = await shop.as('ada');
    const { id: _id, ...old } = (await ada.get('/api/policy')).body;
    await ada.put('/api/policy').send({ ...old, autoApproveCents: 0 }).expect(200);
    await ada.put('/api/policy').send({ ...old, agentDailyBudgetCents: 200 }).expect(409);
    expect((await ada.get('/api/policy')).body.autoApproveCents).toBe(0);
  });

  it('accepts writes only from its own pages, and only as JSON', async () => {
    const sofia = await shop.as('sofia');
    await sofia.post('/api/agent/conversations').set('origin', 'http://localhost:9999').send({ text: 'Hi' }).expect(403);
    await sofia.post('/api/agent/conversations').type('form').send('text=Hi').expect(400);
    await sofia.post('/api/agent/conversations').set('origin', shop.url).send({ text: 'Hi' }).expect(201);
    await sofia.post('/api/agent/conversations').set('origin', 'http://localhost:4200').send({ text: 'Hi' }).expect(201);
  });

  it('keeps the session out of reach of scripts and other sites', async () => {
    const cookie = (await request(shop.url).post('/api/session')
      .send({ email: 'sofia@juniper.example', password: 'only-for-the-tests' })).get('Set-Cookie')![0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
  });

  it('does nothing for a page that shows somebody else', async () => {
    const marco = await shop.as('marco');
    const sofiaId = (await shop.db.select().from(users).where(eq(users.email, 'sofia@juniper.example')))[0].id;
    await marco.get('/api/orders').set('x-person', String(sofiaId)).expect(412);
  });

  it('limits guessing across many accounts from one address', async () => {
    const statuses = [];
    for (let i = 0; i < 45; i++) {
      statuses.push((await request(shop.url).post('/api/session').send({ email: `user${i}@juniper.example`, password: 'guess' })).status);
    }
    expect(statuses.slice(0, 40).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(40).every((s) => s === 429)).toBe(true);
  });

  it('makes a new person choose a password that the admin does not know', async () => {
    const ada = await shop.as('ada');
    const { id } = (await ada.post('/api/users').send({ email: 'nina@juniper.example', name: 'Nina', role: 'SUPPORT', password: 'chosen-by-the-admin' }).expect(201)).body;
    const nina = request.agent(shop.url);
    const signIn = (password: string) => nina.post('/api/session').send({ email: 'nina@juniper.example', password });
    expect((await signIn('chosen-by-the-admin').expect(200)).body.mustChangePassword).toBe(true);
    await nina.get('/api/orders').expect(403);
    await nina.post('/api/session/password').send({ current: 'wrong', next: 'chosen-by-nina-herself' }).expect(400);
    await nina.post('/api/session/password').send({ current: 'chosen-by-the-admin', next: 'chosen-by-the-admin' }).expect(400);
    await nina.post('/api/session/password').send({ current: 'chosen-by-the-admin', next: 'chosen-by-nina-herself' }).expect(204);
    await nina.get('/api/orders').expect(200);
    await signIn('chosen-by-the-admin').expect(401);
    await signIn('chosen-by-nina-herself').expect(200);
    await ada.post(`/api/users/${id}/password`).send({ password: 'chosen-by-the-admin' }).expect(204);
    await nina.get('/api/session').expect(401);
    expect((await signIn('chosen-by-the-admin').expect(200)).body.mustChangePassword).toBe(true);
  });

  it('keeps one admin when two remove each other at the same moment', async () => {
    const ada = await shop.as('ada');
    const all = (await ada.get('/api/users')).body as { id: number; email: string }[];
    const [adaId, marcoId] = ['ada', 'marco'].map((n) => all.find((u) => u.email.startsWith(n))!.id);
    await ada.patch(`/api/users/${marcoId}`).send({ role: 'ADMIN' }).expect(200);
    const marco = await shop.as('marco');
    let both: Promise<{ status: number }[]> = Promise.resolve([]);
    await shop.db.transaction(async (tx) => { // Both requests wait for these rows, so they really overlap.
      await tx.select().from(users).orderBy(users.id).for('update');
      both = Promise.all([ada.patch(`/api/users/${marcoId}`).send({ role: 'VIEWER' }), marco.patch(`/api/users/${adaId}`).send({ role: 'VIEWER' })]);
      await pause(400);
    });
    const results = await both;
    expect(results.map((x) => x.status).sort()).toEqual([200, 403]); // One wins, and the other is told why.
    expect(await shop.db.select().from(users).where(eq(users.role, 'ADMIN'))).toHaveLength(1);
  });

  it('approving while an admin edits people never fails with a server error', async () => {
    const agent = await shop.mcp((await shop.token()).token);
    const [ada, sofia] = [await shop.as('ada'), await shop.as('sofia')];
    const id = (await ada.get('/api/users')).body.find((u: any) => u.email.startsWith('sofia')).id;
    await shop.db.update(policy).set({ autoApproveCents: 0 });
    for (let i = 0; i < 15; i++) {
      const { data } = await agent.refund(1043, 100);
      const seen = (await sofia.get(`/api/proposals/${data.proposalId}`)).body.fingerprint;
      const results = await Promise.all([
        sofia.post(`/api/proposals/${data.proposalId}/approve`).send({ fingerprint: seen }), ada.patch(`/api/users/${id}`).send({ role: 'SUPPORT' }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
    }
  });

  it('answers impossible ids politely', async () => {
    const ada = await shop.as('ada');
    for (const path of ['orders/99999999999', 'proposals/0', 'tickets/abc']) await ada.get(`/api/${path}`).expect(400);
  });
});

describe('the action log', () => {
  beforeEach(async () => { shop = await TestShop.open(); });

  it('has an entry for every change of settings, people and tokens', async () => {
    const ada = await shop.as('ada');
    const { id: _id, ...current } = (await ada.get('/api/policy')).body;
    await ada.put('/api/policy').send(current).expect(200);
    const { id } = (await ada.post('/api/users').send({ email: 'n@juniper.example', name: 'N', role: 'VIEWER', password: 'chosen-by-the-admin' })).body;
    await ada.patch(`/api/users/${id}`).send({ active: false }).expect(200);
    await ada.post(`/api/users/${id}/password`).send({ password: 'chosen-by-the-admin' }).expect(204);
    await ada.delete(`/api/agent-tokens/${(await ada.post('/api/agent-tokens').send({ name: 't' })).body.id}`).expect(204);
    const text = JSON.stringify(await shop.db.select().from(auditLog));
    for (const action of ['signed_in', 'policy_changed', 'user_added', 'user_changed', 'password_reset', 'agent_token_created', 'agent_token_revoked']) {
      expect(text).toContain(`"${action}"`);
    }
    expect(text).not.toContain('chosen-by-the-admin');
    expect(text).not.toContain('cs_agent_');
  });

  it('stays one chain when much happens at once', async () => {
    await Promise.all(Array.from({ length: 12 }, () => shop.as('theo')));
    const theo = await shop.as('theo');
    expect((await theo.get('/api/log/check')).body).toMatchObject({ intact: true, entries: 13 });
  });

  it('notices when the newest entries of a refund are deleted', async () => {
    const theo = await shop.as('theo');
    const { data } = await (await shop.mcp((await shop.token()).token)).refund(1041, 1_800);
    await shop.db.execute(sql`alter table audit_log disable trigger audit_log_append_only`);
    await shop.db.delete(auditLog).where(eq(auditLog.proposalId, data.proposalId));
    expect((await theo.get('/api/log/check')).body).toMatchObject({ intact: false, missingFor: data.proposalId });
  });
});

describe('proposals', () => {
  beforeEach(async () => { shop = await TestShop.open(); });

  it('ties the fingerprint to everything the person reads', () => {
    const base = { id: 1, kind: 'REFUND', orderId: 2, amountCents: 3, reason: 'a' } as const;
    const others = [{ id: 9 }, { kind: 'CANCELLATION' as const }, { orderId: 9 }, { amountCents: 9 }, { reason: 'b' }];
    expect(new Set([base, ...others.map((o) => ({ ...base, ...o }))].map(fingerprint)).size).toBe(6);
  });

  it('frees the daily limit after 24 hours', async () => {
    const agent = await shop.mcp((await shop.token()).token);
    await shop.db.update(policy).set({ autoDailyCents: 2_000 });
    expect((await agent.refund(1041, 2_000)).data.status).toBe('EXECUTED');
    expect((await agent.refund(1042, 2_000)).data.status).toBe('PENDING');
    await shop.db.execute(sql`alter table refunds disable trigger refunds_append_only`);
    await shop.db.update(refunds).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
    expect((await agent.refund(1043, 2_000)).data.status).toBe('EXECUTED');
  });

  it('can cancel an order that was already refunded, so that it is not shipped', async () => {
    const agent = await shop.mcp((await shop.token()).token);
    await shop.db.update(policy).set({ autoApproveCents: 20_000, supportLimitCents: 30_000, autoDailyCents: 100_000 });
    await shop.db.update(orders).set({ totalCents: 10_000 }).where(eq(orders.id, 1045));
    await agent.refund(1045, 10_000);
    const { data } = await agent.call('propose_cancellation', { orderId: 1045, reason: 'The order was already refunded.', requestKey: 'cancel-1' });
    const sofia = await shop.as('sofia');
    const seen = (await sofia.get(`/api/proposals/${data.proposalId}`)).body.fingerprint;
    await sofia.post(`/api/proposals/${data.proposalId}/approve`).send({ fingerprint: seen }).expect(200);
    expect((await sofia.get('/api/orders/1045')).body).toMatchObject({ status: 'CANCELLED', refundedCents: 10_000 });
  });

  it('marks ticket subjects as untrusted text', async () => {
    const { tickets } = (await (await shop.mcp((await shop.token()).token)).call('list_tickets')).data;
    expect(tickets[0].subject).toBeUndefined();
    expect(tickets[0].untrustedCustomerText.subject).toBeTruthy();
  });

  it('says so when the agent was interrupted', async () => {
    const sofia = await shop.as('sofia');
    const me = (await sofia.get('/api/session')).body;
    const [{ id }] = await shop.db.insert(conversations).values({ userId: me.id, title: 'x', busyUntil: new Date(Date.now() - 1000) }).returning();
    await shop.db.insert(messages).values({ conversationId: id, role: 'user', content: [{ type: 'text', text: 'x' }] });
    const { body } = await sofia.get(`/api/agent/conversations/${id}`).expect(200);
    expect(body).toMatchObject({ busy: false, items: [{ type: 'person' }, { type: 'notice' }] });
  });
});

it('sets aside at least one token per byte, and never tries a paid call twice', async () => {
  let tried = 0;
  const model: Model = {
    name: 'test', simulated: true, price: { input: 1, output: 0 },
    reply: async (r) => { tried++; return { complete: true, content: [{ type: 'text', text: 'Hi' }] as any, inputTokens: Buffer.byteLength(JSON.stringify(r)), outputTokens: 0 }; },
  };
  shop = await TestShop.open(model);
  await shop.db.update(policy).set({ agentDailyBudgetCents: 1 });
  const [{ id: userId }] = await shop.db.select().from(users).limit(1);
  const [{ id }] = await shop.db.insert(conversations).values({ userId, title: 'x' }).returning();
  const costs = shop.app.get(CostsService);
  const big = { system: '\u{1F9FE}'.repeat(1_500), messages: [], tools: [] };
  await costs.call(id, userId, big);
  await expect(costs.call(id, userId, big)).rejects.toThrow(/budget/);
  expect((await costs.overview()).todayMicros).toBeLessThanOrEqual(10_000);
  expect(tried).toBe(1);

  let requests = 0;
  const { createServer } = await import('node:http');
  const claude = createServer((q) => { requests++; q.socket.destroy(); });
  await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
  const real = new ClaudeModel('key', 'claude-haiku-5-5', `http://127.0.0.1:${(claude.address() as { port: number }).port}`);
  await expect(real.reply({ system: '', messages: [], tools: [] })).rejects.toMatchObject({ billed: true });
  expect(requests).toBe(1);
  claude.close();
});
