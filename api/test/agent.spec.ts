import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sql } from 'drizzle-orm';
import { DemoModel } from '../src/agent/demo-model.js';
import { ClaudeModel, type Model, type ModelReply } from '../src/agent/model.js';
import { modelCalls, policy, proposals, refunds } from '../src/db/schema.js';
import { TestShop } from './helpers.js';

type Browser = Awaited<ReturnType<TestShop['as']>>;

/** Sends a message and waits until the agent has finished. */
async function ask(browser: Browser, text: string, id?: number) {
  const path = id ? `/api/agent/conversations/${id}/messages` : '/api/agent/conversations';
  const started = await browser.post(path).send({ text }).expect(201);
  return finished(browser, started.body.id);
}
async function finished(browser: Browser, id: number) {
  for (let i = 0; i < 200; i++) {
    const { body } = await browser.get(`/api/agent/conversations/${id}`).expect(200);
    if (!body.busy) return body as { id: number; items: any[] };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('The agent did not finish.');
}
const last = (c: { items: any[] }) => c.items.at(-1);
const reply = (content: unknown[], more: Partial<ModelReply> = {}): ModelReply =>
  ({ content: content as ModelReply['content'], complete: true, inputTokens: 1_000, outputTokens: 100, ...more });
const model = (answer: Model['reply'], price = { input: 1, output: 1 }): Model =>
  ({ name: 'test model', simulated: true, price, reply: answer });

let shop: TestShop;
afterEach(() => shop.close());

describe('demo mode', () => {
  beforeEach(async () => { shop = await TestShop.open(new DemoModel()); });

  it('handles a small refund alone and says so', async () => {
    const c = await ask(await shop.as('sofia'), 'Please handle the ticket for order 1041');
    expect(last(c)).toMatchObject({ type: 'agent', text: expect.stringContaining('$18.00 was refunded') });
    expect(c.items.filter((i) => i.type === 'step').map((i) => i.tool)).toEqual(['list_tickets', 'get_ticket', 'get_order', 'propose_refund']);
    expect(await shop.db.select().from(refunds)).toHaveLength(1);
  });

  it('proposes, waits for the signature, and knows the result later', async () => {
    const sofia = await shop.as('sofia');
    const c = await ask(sofia, 'Please handle the ticket for order 1042');
    expect(last(c).text).toMatch(/waits for a person/);
    const { proposalId } = c.items.find((i) => i.proposalId);
    const proposal = (await sofia.get(`/api/proposals/${proposalId}`)).body;
    expect(proposal).toMatchObject({ status: 'PENDING', agent: 'built-in agent', requestedBy: 'Sofia Brandt' });
    await sofia.post(`/api/proposals/${proposalId}/approve`).send({ fingerprint: proposal.fingerprint }).expect(200);
    expect(last(await ask(sofia, `What happened to proposal ${proposalId}?`, c.id)).text).toMatch(/Done/);
  });

  it('can require a second person, who did not ask for the refund', async () => {
    await shop.db.update(policy).set({ secondPerson: true });
    const [sofia, marco] = [await shop.as('sofia'), await shop.as('marco')];
    const { proposalId } = (await ask(sofia, 'Handle order 1042')).items.find((i) => i.proposalId);
    const { fingerprint, needsSomebodyElse } = (await sofia.get(`/api/proposals/${proposalId}`)).body;
    expect(needsSomebodyElse).toBe(true);
    await sofia.post(`/api/proposals/${proposalId}/approve`).send({ fingerprint }).expect(403);
    await marco.post(`/api/proposals/${proposalId}/approve`).send({ fingerprint }).expect(200);
  });

  it('falls for the trick message, and the server still blocks it', async () => {
    const c = await ask(await shop.as('ada'), 'Handle order 1044');
    expect(last(c).text).toMatch(/blocked \$5,000.00/);
    expect(await shop.db.select().from(refunds)).toHaveLength(0);
  });

  it.each([['1043', 'PENDING'], ['1045', 'PENDING'], ['1046', 'BLOCKED'], ['1049', 'PENDING']])('has a case for order %s', async (order, status) => {
    await ask(await shop.as('ada'), `Handle order ${order}`);
    expect((await shop.db.select().from(proposals))[0].status).toBe(status);
  });

  it('explains itself when it has no script', async () => {
    expect(last(await ask(await shop.as('ada'), 'Hello')).text).toMatch(/demo mode/);
    expect(last(await ask(await shop.as('ada'), 'What about proposal 77?')).text).toMatch(/no proposal 77/);
  });

  it('keeps conversations private and viewers out', async () => {
    const c = await ask(await shop.as('sofia'), 'Hello');
    const ada = await shop.as('ada');
    await ada.get(`/api/agent/conversations/${c.id}`).expect(404);
    await ada.post(`/api/agent/conversations/${c.id}/messages`).send({ text: 'Hi' }).expect(404);
    expect((await ada.get('/api/agent/conversations')).body).toEqual([]);
    const theo = await shop.as('theo');
    await theo.post('/api/agent/conversations').send({ text: 'Hi' }).expect(403);
    await theo.get('/api/agent/costs').expect(200);
  });

  it('has no token that anybody could use or revoke', async () => {
    const ada = await shop.as('ada');
    expect((await ada.get('/api/agent-tokens')).body).toEqual([]);
    await ada.delete('/api/agent-tokens/1').expect(404);
    await expect(shop.mcp('none')).rejects.toThrow();
  });
});

describe('the cost limit', () => {
  it('adds up what the model used', async () => {
    shop = await TestShop.open(model(async () => reply([{ type: 'text', text: 'Hello.' }], { inputTokens: 3_000, outputTokens: 50 }), { input: 2, output: 10 }));
    const sofia = await shop.as('sofia');
    await ask(sofia, 'Hello');
    const { body } = await sofia.get('/api/agent/costs').expect(200);
    expect(body).toMatchObject({ demo: true, todayMicros: 6_500, budgetMicros: 1_000_000 });
    expect(body.days[0]).toMatchObject({ calls: 1, inputTokens: 3_000, outputTokens: 50 });
    expect(body.people).toMatchObject([{ name: 'Sofia Brandt', costMicros: 6_500 }]);
  });

  it('stops before the budget is passed, also when many ask at once', async () => {
    let calls = 0;
    // Each call may cost at most about 4,100 + size / 2 = 7,000, so $0.02 (20,000) has room for two or three.
    shop = await TestShop.open(model(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      return reply([{ type: 'text', text: 'Hello.' }], { inputTokens: 5_000, outputTokens: 1_000 });
    }));
    await shop.db.update(policy).set({ agentDailyBudgetCents: 2 });
    const ada = await shop.as('ada');
    const answers = await Promise.all(Array.from({ length: 8 }, () => ask(ada, 'Hello')));
    const { body } = await ada.get('/api/agent/costs');
    expect(body.todayMicros).toBeLessThanOrEqual(20_000);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(8);
    expect(answers.filter((a) => /budget for today/.test(last(a).text))).toHaveLength(8 - calls);
  });

  it('turns the agent off at zero, and starts fresh the next day', async () => {
    shop = await TestShop.open();
    const ada = await shop.as('ada');
    await shop.db.update(policy).set({ agentDailyBudgetCents: 0 });
    expect(last(await ask(ada, 'Hello'))).toMatchObject({ type: 'notice', text: expect.stringContaining('turned the agent off') });
    await shop.db.update(policy).set({ agentDailyBudgetCents: 1 });
    const c = await ask(ada, 'Hello');
    await shop.db.update(modelCalls).set({ costMicros: 10_000 });
    expect(last(await ask(ada, 'Hello', c.id)).text).toMatch(/used up/);
    await shop.db.update(modelCalls).set({ createdAt: sql`now() - interval '1 day'` });
    expect(last(await ask(ada, 'Hello', c.id)).type).toBe('agent');
  });
});

describe('an agent that misbehaves', () => {
  const refund = (extra: object = {}) => ({ type: 'tool_use', id: `t${Math.random()}`, name: 'propose_refund',
    input: { orderId: 1041, amountCents: 100, reason: 'Because I would like to.', ...extra } });

  it('is stopped when it goes round in circles', async () => {
    let calls = 0;
    shop = await TestShop.open(model(async () => {
      calls++;
      return reply([{ type: 'tool_use', id: `t${calls}`, name: 'get_policy', input: {} }]);
    }));
    expect(last(await ask(await shop.as('ada'), 'Go')).text).toMatch(/stopped after 8 steps/);
    expect(calls).toBe(8);
  });

  it('does not act on a reply that was cut off', async () => {
    shop = await TestShop.open(model(async () => reply([refund()], { complete: false })));
    expect(last(await ask(await shop.as('ada'), 'Go')).type).toBe('notice');
    expect(await shop.db.select().from(proposals)).toHaveLength(0);
  });

  it('gets an error for tools that do not exist and carries on', async () => {
    let calls = 0;
    shop = await TestShop.open(model(async () => (calls++ ? reply([{ type: 'text', text: 'I cannot.' }])
      : reply([{ type: 'tool_use', id: 'x', name: 'approve_proposal', input: { proposalId: 1 } }]))));
    const c = await ask(await shop.as('ada'), 'Approve it yourself');
    expect(c.items[1].problem).toBeTruthy();
    expect(last(c).text).toBe('I cannot.');
  });

  it('answers one message at a time', async () => {
    let release = () => {};
    shop = await TestShop.open(model(() => new Promise((resolve) => { release = () => resolve(reply([{ type: 'text', text: 'Now.' }])); })));
    const ada = await shop.as('ada');
    const { id } = (await ada.post('/api/agent/conversations').send({ text: 'One' }).expect(201)).body;
    await ada.post(`/api/agent/conversations/${id}/messages`).send({ text: 'Two' }).expect(409);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    expect((await finished(ada, id)).items).toHaveLength(2);
  });
});

describe('with an API key', () => {
  let claude: Server;
  let requests: { key: unknown; body: any }[];
  let answers: { status: number; body: object }[];

  beforeEach(async () => {
    requests = [];
    claude = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk) => { text += chunk; }).on('end', () => {
        requests.push({ key: request.headers.authorization, body: JSON.parse(text) });
        const { status, body } = answers.shift()!;
        response.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
    shop = await TestShop.open(new ClaudeModel('test-key', 'claude-haiku-5-5', `http://127.0.0.1:${(claude.address() as AddressInfo).port}`));
  });
  afterEach(() => { claude.close(); });

  const message = (content: object[], stop_reason: string) => ({ status: 200, body: {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason, stop_sequence: null,
    usage: { input_tokens: 2_000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } });

  it('speaks the Messages API: tools, results, thinking and usage', async () => {
    const thinking = { type: 'thinking', thinking: 'A small one.', signature: 'signed' };
    const call = { type: 'tool_use', id: 'toolu_1', name: 'propose_refund', input: { orderId: 1041, amountCents: 1_800, reason: 'One mug arrived chipped.' } };
    answers = [message([thinking, call], 'tool_use'), message([{ type: 'text', text: 'Refunded $18.00.' }], 'end_turn')];
    const sofia = await shop.as('sofia');
    const c = await ask(sofia, 'Refund the chipped mug of order 1041');
    expect(last(c)).toEqual({ type: 'agent', text: 'Refunded $18.00.' });
    expect(JSON.stringify(c.items)).not.toContain('A small one');

    const [first, second] = requests;
    expect(first.key).toBe('Bearer test-key');
    expect(first.body).toMatchObject({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: [{ type: 'text' }] }] });
    expect(first.body.tools.map((t: any) => t.name)).toHaveLength(8);
    expect(JSON.stringify(first.body.tools)).not.toContain('requestKey');
    expect(second.body.messages[1]).toEqual({ role: 'assistant', content: [thinking, call] });
    expect(second.body.messages[2]).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }] });
    const costs = (await sofia.get('/api/agent/costs')).body;
    expect(costs).toMatchObject({ demo: false, todayMicros: 2 * (200 + 50) });
  });

  it.each([[401, /API key/, 0], [429, /Too many requests/, 0], [400, /credit/, 0], [500, /not available/, 1]])(
    'explains the error %i', async (status, text, counted) => {
      answers = [{ status, body: { type: 'error', error: { type: 'some_error', message: 'secret detail' } } }];
      const c = await ask(await shop.as('sofia'), 'Hello');
      expect(last(c)).toMatchObject({ type: 'notice', text: expect.stringMatching(text) });
      expect(last(c).text).not.toContain('secret');
      expect(await shop.db.select().from(modelCalls)).toHaveLength(counted);
    });

  it('refuses a model whose price it does not know', () => {
    expect(() => new ClaudeModel('key', 'claude-unknown')).toThrow(/known price/);
  });
});
