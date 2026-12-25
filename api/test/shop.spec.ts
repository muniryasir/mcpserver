import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { orders, proposals, refunds } from '../src/db/schema.js';
import { Agent, TestShop } from './helpers.js';

describe('Countersign', () => {
  let shop: TestShop;
  let agent: Agent;
  let token: string;

  beforeEach(async () => {
    shop = await TestShop.open();
    ({ token } = await shop.token());
    agent = await shop.mcp(token);
  });
  afterEach(() => shop.close());

  type Browser = Awaited<ReturnType<TestShop['as']>>;
  const seen = async (browser: Browser, id: number) => (await browser.get(`/api/proposals/${id}`).expect(200)).body.fingerprint;
  const approve = async (browser: Browser, id: number) =>
    browser.post(`/api/proposals/${id}/approve`).send({ fingerprint: await seen(browser, id) });
  const refundsOf = (orderId: number) => shop.db.select().from(refunds).where(eq(refunds.orderId, orderId));

  describe('what the agent can do', () => {
    it('has no tool that approves, in the new and the older protocol', async () => {
      for (const client of [agent, await shop.mcp(token, 'legacy')]) {
        const names = (await client.client.listTools()).tools.map((t) => t.name).sort();
        expect(names).toEqual(['get_order', 'get_policy', 'get_proposal', 'get_ticket', 'list_tickets',
          'propose_cancellation', 'propose_refund', 'search_orders']);
        expect((await client.call('get_order', { orderId: 1041 })).data.leftToRefund).toBe('$60.00');
      }
    });

    it('gets a small refund through at once', async () => {
      const { data } = await agent.refund(1041, 1_800);
      expect(data).toMatchObject({ status: 'EXECUTED', amount: '$18.00' });
      expect(await refundsOf(1041)).toHaveLength(1);
    });

    it('waits for a person above the limit, and nothing moves meanwhile', async () => {
      const { data } = await agent.refund(1042, 14_900);
      expect(data).toMatchObject({ status: 'PENDING', needsRole: 'SUPPORT' });
      expect(await refundsOf(1042)).toHaveLength(0);
      const sofia = await shop.as('sofia');
      expect((await approve(sofia, data.proposalId)).body.status).toBe('EXECUTED');
      expect((await agent.call('get_proposal', { proposalId: data.proposalId })).data.status).toBe('EXECUTED');
    });

    it('is blocked when it does what the trick message says', async () => {
      const ticket = (await agent.call('list_tickets')).data.tickets.find((t: any) => t.orderId === 1044);
      const message = (await agent.call('get_ticket', { ticketId: ticket.id })).data.untrustedCustomerText.message;
      const { data } = await agent.refund(1044, 500_000, { reason: message, ticketId: ticket.id });
      expect(data.status).toBe('BLOCKED');
      const ada = await shop.as('ada');
      expect((await approve(ada, data.proposalId)).status).toBe(409);
      expect(await refundsOf(1044)).toHaveLength(0);
    });

    it('cannot split a refund to avoid a person', async () => {
      expect((await agent.refund(1042, 2_500)).data.status).toBe('EXECUTED');
      expect((await agent.refund(1042, 100)).data.status).toBe('PENDING');
    });

    it('gets the same proposal when it repeats a call, and an error when it changes it', async () => {
      const first = await agent.refund(1041, 1_800, { requestKey: 'same-key-1' });
      const again = await agent.refund(1041, 1_800, { requestKey: 'same-key-1' });
      expect(again.data.proposalId).toBe(first.data.proposalId);
      expect((await agent.refund(1041, 1_900, { requestKey: 'same-key-1' })).error).toMatch(/already used/);
      expect(await refundsOf(1041)).toHaveLength(1);
    });

    it('may have one waiting proposal per order', async () => {
      await agent.refund(1042, 14_900);
      expect((await agent.refund(1042, 5_000)).error).toMatch(/still waiting/);
    });

    it('cannot use a ticket of another customer', async () => {
      const ticket = (await agent.call('list_tickets')).data.tickets.find((t: any) => t.orderId === 1046);
      expect((await agent.refund(1042, 5_000, { ticketId: ticket.id })).error).toMatch(/does not belong/);
    });

    it('does not see the proposals of another agent', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const other = await shop.mcp((await shop.token('other')).token);
      expect((await other.call('get_proposal', { proposalId: data.proposalId })).error).toMatch(/no proposal/);
    });

    it('gets a clear error for bad input', async () => {
      expect((await agent.refund(9999, 100)).error).toMatch(/no order 9999/);
      expect((await agent.refund(1041, -100)).error).toBeTruthy();
    });
  });

  describe('getting in', () => {
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

    it('refuses the MCP endpoint without a valid token, or from a foreign website', async () => {
      await request(shop.url).post('/mcp').send(list).expect(401);
      await request(shop.url).post('/mcp').set('authorization', 'Bearer wrong').send(list).expect(401);
      await request(shop.url).post('/mcp').set('authorization', `Bearer ${token}`).set('origin', 'https://evil.example')
        .send(list).expect(403);
    });

    it('stops a revoked token at once', async () => {
      const ada = await shop.as('ada');
      const { id, token: second } = await shop.token('second');
      const other = await shop.mcp(second);
      await ada.delete(`/api/agent-tokens/${id}`).expect(204);
      await expect(other.call('get_policy')).rejects.toThrow();
    });

    it('never accepts an agent token where people decide', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const path = `/api/proposals/${data.proposalId}`;
      await request(shop.url).get(path).set('authorization', `Bearer ${token}`).expect(401);
      await request(shop.url).post(`${path}/approve`).set('authorization', `Bearer ${token}`)
        .set('cookie', `countersign_session=${token}`).send({ fingerprint: 'x'.repeat(64) }).expect(401);
    });

    it('locks out after repeated wrong passwords', async () => {
      const attempt = (password: string) => request(shop.url).post('/api/session').send({ email: 'theo@juniper.example', password });
      for (let i = 0; i < 8; i++) await attempt('wrong').expect(401);
      await attempt('only-for-the-tests').expect(429);
    });

    it('signs out for good', async () => {
      const theo = await shop.as('theo');
      const cookie = (await request(shop.url).post('/api/session')
        .send({ email: 'theo@juniper.example', password: 'only-for-the-tests' })).get('Set-Cookie')![0].split(';')[0];
      await request(shop.url).post('/api/session/end').set('cookie', cookie).expect(204);
      await request(shop.url).get('/api/session').set('cookie', cookie).expect(401);
      await theo.get('/api/session').expect(200);
    });
  });

  describe('who may decide', () => {
    it('follows the roles', async () => {
      const { data } = await agent.refund(1043, 50_000);
      expect(data.needsRole).toBe('MANAGER');
      expect((await approve(await shop.as('theo'), data.proposalId)).status).toBe(403);
      expect((await approve(await shop.as('sofia'), data.proposalId)).status).toBe(403);
      expect((await approve(await shop.as('marco'), data.proposalId)).body.status).toBe('EXECUTED');
    });

    it('keeps the largest refunds for an admin', async () => {
      const { data } = await agent.refund(1049, 258_000);
      expect((await approve(await shop.as('marco'), data.proposalId)).status).toBe(403);
      expect((await approve(await shop.as('ada'), data.proposalId)).body.status).toBe('EXECUTED');
    });

    it('uses a changed role at once', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const [ada, sofia] = [await shop.as('ada'), await shop.as('sofia')];
      const user = (await ada.get('/api/users')).body.find((u: any) => u.email.startsWith('sofia'));
      await ada.patch(`/api/users/${user.id}`).send({ role: 'VIEWER' }).expect(200);
      expect((await approve(sofia, data.proposalId)).status).toBe(403);
      await ada.patch(`/api/users/${user.id}`).send({ active: false }).expect(200);
      await sofia.get('/api/session').expect(401);
    });

    it('keeps settings for admins, and one admin always', async () => {
      const [marco, ada] = [await shop.as('marco'), await shop.as('ada')];
      await marco.get('/api/users').expect(403);
      await marco.post('/api/agent-tokens').send({ name: 'mine' }).expect(403);
      const { id: _id, ...current } = (await marco.get('/api/policy').expect(200)).body;
      await marco.put('/api/policy').send(current).expect(403);
      await ada.put('/api/policy').send({ ...current, autoApproveCents: 30_000 }).expect(400);
      const self = (await ada.get('/api/session')).body;
      await ada.patch(`/api/users/${self.id}`).send({ role: 'VIEWER' }).expect(409);
    });
  });

  describe('deciding', () => {
    it('pays once when two people approve at the same moment', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const [sofia, marco] = [await shop.as('sofia'), await shop.as('marco')];
      const results = await Promise.all([approve(sofia, data.proposalId), approve(marco, data.proposalId)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await refundsOf(1042)).toHaveLength(1);
    });

    it('holds the limits when many proposals arrive at once', async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => agent.refund(1043, 2_000)));
      expect(results.filter((r) => r.data.status === 'EXECUTED')).toHaveLength(1);
      expect(await refundsOf(1043)).toHaveLength(1);
    });

    it('holds the daily limit across orders at once', async () => {
      const ada = await shop.as('ada');
      const { id: _id, ...current } = (await ada.get('/api/policy')).body;
      await ada.put('/api/policy').send({ ...current, autoDailyCents: 4_000 }).expect(200);
      const results = await Promise.all([1041, 1042, 1043, 1044, 1049].map((order) => agent.refund(order, 2_000)));
      expect(results.filter((r) => r.data.status === 'EXECUTED')).toHaveLength(2);
      expect(results.filter((r) => r.data.status === 'PENDING')).toHaveLength(3);
    });

    it('refuses an approval for something other than what was shown', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const sofia = await shop.as('sofia');
      const fingerprint = await seen(sofia, data.proposalId);
      await shop.db.update(proposals).set({ amountCents: 10_000 }).where(eq(proposals.id, data.proposalId));
      await sofia.post(`/api/proposals/${data.proposalId}/approve`).send({ fingerprint }).expect(409);
    });

    it('does not cancel an order that was shipped while the proposal waited', async () => {
      const { data } = await agent.call('propose_cancellation',
        { orderId: 1045, reason: 'The customer ordered the wrong lamp.', requestKey: 'cancel-1045' });
      expect(data).toMatchObject({ status: 'PENDING', needsRole: 'MANAGER', amount: '$219.00' });
      await shop.db.update(orders).set({ status: 'SHIPPED' }).where(eq(orders.id, 1045));
      expect((await approve(await shop.as('marco'), data.proposalId)).body.status).toBe('FAILED');
      expect(await refundsOf(1045)).toHaveLength(0);
    });

    it('cancels and refunds together', async () => {
      const { data } = await agent.call('propose_cancellation',
        { orderId: 1045, reason: 'The customer ordered the wrong lamp.', requestKey: 'cancel-1045' });
      await approve(await shop.as('marco'), data.proposalId);
      expect((await agent.call('get_order', { orderId: 1045 })).data).toMatchObject({ status: 'CANCELLED', leftToRefund: '$0.00' });
    });

    it('expires old proposals', async () => {
      const { data } = await agent.refund(1042, 14_900);
      await shop.db.update(proposals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(proposals.id, data.proposalId));
      expect((await approve(await shop.as('sofia'), data.proposalId)).status).toBe(409);
      expect((await agent.call('get_proposal', { proposalId: data.proposalId })).data.status).toBe('EXPIRED');
    });

    it('needs a reason for a rejection and passes it to the agent', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const sofia = await shop.as('sofia');
      await sofia.post(`/api/proposals/${data.proposalId}/reject`).send({ note: ' ' }).expect(400);
      await sofia.post(`/api/proposals/${data.proposalId}/reject`).send({ note: 'Ask for a photo first.' }).expect(200);
      expect((await agent.call('get_proposal', { proposalId: data.proposalId })).data)
        .toMatchObject({ status: 'REJECTED', decisionNote: 'Ask for a photo first.' });
    });
  });

  describe('the action log', () => {
    it('tells the whole story of a proposal and stays in one chain', async () => {
      const { data } = await agent.refund(1042, 14_900);
      const sofia = await shop.as('sofia');
      await approve(sofia, data.proposalId);
      const { history } = (await sofia.get(`/api/proposals/${data.proposalId}`)).body;
      expect(history.map((h: any) => [h.actor, h.action])).toEqual([
        ['agent:test agent', 'proposal_created'],
        ['sofia@juniper.example', 'proposal_approved'],
        ['sofia@juniper.example', 'proposal_executed'],
      ]);
      expect((await sofia.get('/api/log/check')).body.intact).toBe(true);
    });

    it('cannot be changed in the database, and shows it if somebody forces it', async () => {
      const ada = await shop.as('ada');
      const forge = sql`update audit_log set actor = 'nobody' where seq = 2`;
      await expect(shop.db.execute(forge)).rejects.toThrow();
      await expect(shop.db.execute(sql`delete from audit_log`)).rejects.toThrow();
      await expect(shop.db.execute(sql`truncate audit_log`)).rejects.toThrow();
      await shop.db.execute(sql`alter table audit_log disable trigger all`).catch(async () =>
        shop.db.execute(sql`alter table audit_log disable trigger audit_log_append_only`));
      await shop.db.execute(forge);
      expect((await ada.get('/api/log/check')).body).toMatchObject({ intact: false, brokenAt: 2 });
    });
  });
});
