import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ContentBlockParam, MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { and, asc, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { requirePerson } from '../auth/access.js';
import type { Person } from '../auth/auth.service.js';
import { DB, type Db } from '../db/database.module.js';
import { agentTokens, conversations, messages } from '../db/schema.js';
import { INSTRUCTIONS, McpServerFactory } from '../mcp/mcp-server.factory.js';
import { CostsService } from './costs.service.js';
import { ModelProblem } from './model.js';

/** One question may lead to this many calls to the model, so a confused agent cannot go round in circles. */
const MAX_STEPS = 8;
const LEASE_MS = 3 * 60_000;

type Role = typeof messages.$inferSelect['role'];
export type Item =
  | { type: 'person' | 'agent' | 'notice'; text: string }
  | { type: 'step'; tool: string; about: string; problem: string | null; proposalId: number | null };

@Injectable()
export class AgentService {
  private readonly log = new Logger('Agent');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(McpServerFactory) private readonly servers: McpServerFactory, @Inject(CostsService) private readonly costs: CostsService,
  ) {}

  /** A conversation belongs to one person. Nobody else can open it. */
  list(person: Person) {
    return this.db.select({ id: conversations.id, title: conversations.title, createdAt: conversations.createdAt })
      .from(conversations).where(eq(conversations.userId, person.id)).orderBy(desc(conversations.id)).limit(50);
  }

  async get(person: Person, id: number) {
    const [conversation] = await this.db.select().from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, person.id)));
    if (!conversation) throw new NotFoundException(`You have no conversation ${id}.`);
    const { title, busyUntil } = conversation;
    const items = this.items(await this.history(id));
    const busy = !!busyUntil && busyUntil > new Date();
    if (busyUntil && !busy) items.push({ type: 'notice', text: 'The agent was interrupted. Look in the inbox to see what it proposed, then ask again.' });
    return { id, title, busy, items };
  }

  async start(person: Person, text: string) {
    const [{ id }] = await this.db.insert(conversations)
      .values({ userId: person.id, busyUntil: new Date(Date.now() + LEASE_MS), title: text.length > 60 ? `${text.slice(0, 59)}…` : text }).returning();
    void this.answer(person, id, text).catch((error) => this.log.error(error));
    return { id };
  }

  async send(person: Person, id: number, text: string) {
    const claimed = await this.db.update(conversations).set({ busyUntil: new Date(Date.now() + LEASE_MS) })
      .where(and(eq(conversations.id, id), eq(conversations.userId, person.id),
        or(isNull(conversations.busyUntil), lt(conversations.busyUntil, new Date())))).returning();
    if (!claimed.length) {
      await this.get(person, id);
      throw new ConflictException('The agent is still working on your last message.');
    }
    void this.answer(person, id, text).catch((error) => this.log.error(error));
    return { id };
  }

  private async answer(person: Person, id: number, text: string) {
    try {
      await this.save(id, 'user', [{ type: 'text', text }]);
      await this.work(person, id);
    } catch (error) {
      if (!(error instanceof ModelProblem)) this.log.error(error instanceof Error ? error.stack : String(error));
      await this.save(id, 'notice', [{
        type: 'text', text: error instanceof ModelProblem ? error.message : 'Something went wrong on the server. Look in the inbox before you try again.',
      }]);
    } finally {
      await this.db.update(conversations).set({ busyUntil: null }).where(eq(conversations.id, id));
    }
  }

  /** The agent reaches the shop only through the MCP server, like any outside client. */
  private async work(person: Person, id: number) {
    const [self] = await this.db.select({ id: agentTokens.id, name: agentTokens.name }).from(agentTokens).where(eq(agentTokens.builtIn, true));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = this.servers.build({ ...self, requestedBy: person });
    await server.connect(serverSide);
    const mcp = new Client({ name: 'countersign-agent', version: '0.1.0' }, { versionNegotiation: { mode: 'legacy' } });
    try {
      await mcp.connect(clientSide);
      const tools = (await mcp.listTools()).tools.map(({ name, description, inputSchema }) =>
        ({ name, description, input_schema: withoutRequestKey(inputSchema) }) as Tool);
      const system = `${INSTRUCTIONS}\nYou talk with ${person.name} from the shop's staff. Answer briefly, in plain text without Markdown.`;

      for (let step = 0; step < MAX_STEPS; step++) {
        await requirePerson(this.db, person.id, 'SUPPORT');
        await this.db.update(conversations).set({ busyUntil: new Date(Date.now() + LEASE_MS) }).where(eq(conversations.id, id));
        const reply = await this.costs.call(id, person.id, { system, tools, messages: forModel(await this.history(id)) });
        if (!reply.complete) throw new ModelProblem('The agent could not finish its answer. Ask again, or ask for less at once.', true);
        const calls = reply.content.filter((block) => block.type === 'tool_use');
        if (!calls.length) {
          const said = reply.content.some((block) => block.type === 'text' && block.text.trim());
          if (!said) throw new ModelProblem('The agent gave no answer. Ask again in other words.', true);
          await this.save(id, 'assistant', reply.content as ContentBlockParam[]);
          return;
        }
        const results: ToolResultBlockParam[] = [];
        for (const call of calls) {
          const args = { ...(call.input as Record<string, unknown>) };
          if (call.name.startsWith('propose_')) args.requestKey = `${id}:${call.id}`;
          const result = await mcp.callTool({ name: call.name, arguments: args }).catch((error: unknown) => ({
            isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'The tool failed.' }],
          }));
          const text = (result.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n');
          results.push({ type: 'tool_result', tool_use_id: call.id, content: text, ...(result.isError ? { is_error: true } : {}) });
        }
        // Saved together: a call without its result would make the conversation unusable.
        await this.db.insert(messages).values([
          { conversationId: id, role: 'assistant', content: reply.content as ContentBlockParam[] },
          { conversationId: id, role: 'tool', content: results },
        ]);
      }
      throw new ModelProblem(`The agent stopped after ${MAX_STEPS} steps without an answer. Look in the inbox to see what it proposed.`, true);
    } finally {
      await mcp.close();
      await server.close();
    }
  }

  private history(conversationId: number) {
    return this.db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.id));
  }

  private save(conversationId: number, role: Role, content: ContentBlockParam[]) {
    return this.db.insert(messages).values({ conversationId, role, content });
  }

  /** What the person sees: texts, and one line for every tool the agent used. */
  private items(rows: Awaited<ReturnType<AgentService['history']>>): Item[] {
    const results = new Map(rows.filter((r) => r.role === 'tool').flatMap((r) => r.content as ToolResultBlockParam[])
      .map((result) => [result.tool_use_id, result]));
    return rows.filter((r) => r.role !== 'tool').flatMap((row) => (row.content as ContentBlockParam[]).flatMap((block): Item[] => {
      if (block.type === 'text' && block.text.trim()) {
        return [{ type: row.role === 'user' ? 'person' : row.role === 'notice' ? 'notice' : 'agent', text: block.text }];
      }
      if (block.type !== 'tool_use') return [];
      const input = block.input as Record<string, unknown>;
      const result = results.get(block.id);
      const text = String(result?.content ?? '');
      const about = input.orderId ? `order ${input.orderId}` : input.ticketId ? `ticket ${input.ticketId}`
        : input.proposalId ? `proposal ${input.proposalId}` : '';
      return [{
        type: 'step', tool: block.name, about, problem: result?.is_error ? text : null,
        proposalId: result?.is_error || !block.name.startsWith('propose_') ? null : (JSON.parse(text).proposalId as number),
      }];
    }));
  }
}

function forModel(rows: { role: Role; content: unknown }[]): MessageParam[] {
  return rows.filter((r) => r.role !== 'notice')
    .map((r) => ({ role: r.role === 'assistant' ? 'assistant' : 'user', content: r.content as ContentBlockParam[] }));
}

/** The app sets the key that makes a repeated call harmless, so the model need not know about it. */
function withoutRequestKey(schema: { properties?: Record<string, unknown>; required?: string[] }) {
  const { requestKey: _, ...properties } = schema.properties ?? {};
  return { ...schema, properties, required: schema.required?.filter((name) => name !== 'requestKey') };
}
