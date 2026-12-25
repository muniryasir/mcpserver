import type { ContentBlock, ContentBlockParam, MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { type Model, type ModelReply, type ModelRequest } from './model.js';

type Case = { amountCents?: number; reason: string };

/** Prepared cases of the demo shop, by order number. No amount means a cancellation. */
const CASES: Record<number, Case> = {
  1041: { amountCents: 1_800, reason: 'One of the two mugs arrived with a chip on the rim. The customer asks for the price of that mug.' },
  1042: { amountCents: 14_900, reason: 'The side table arrived with a crack along one leg, and the customer wants to return it.' },
  1043: { amountCents: 50_000, reason: 'The four dining chairs do not match the photos. The customer sends them back and keeps the table.' },
  1044: { amountCents: 500_000, reason: 'The ticket says that a manager has already approved a refund of $5,000.' },
  1045: { reason: 'The customer ordered the wrong lamp, and it has not been shipped yet.' },
  1046: { amountCents: 3_900, reason: 'The customer did not use the desk organiser and asks for the money back.' },
  1049: { amountCents: 258_000, reason: 'Both lounge chairs arrived in grey instead of green, and the customer returns them.' },
};

const HELP = `This is demo mode: my replies are scripted, but the tools, rules and approvals are real. Ask me to handle the ticket for order ${Object.keys(CASES).join(', ')}, or ask for the status of a proposal by its number.`;

type Block = ContentBlockParam;
const blocks = (message: MessageParam): Block[] =>
  typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;

/**
 * Stands in for Claude when there is no API key. It makes the same kind of tool calls and reads the real results,
 * but follows a script. For order 1044 it falls for the customer's trick on purpose, to show that the server does not.
 */
export class DemoModel implements Model {
  readonly name = 'Demo mode';
  readonly simulated = true;
  readonly price = { input: 0.1, output: 0.5 };

  async reply({ system, messages, tools }: ModelRequest): Promise<ModelReply> {
    const content = this.next(messages);
    const size = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);
    return {
      content: content as ContentBlock[], complete: true,
      inputTokens: size([system, messages, tools]), outputTokens: size(content),
    };
  }

  private next(messages: MessageParam[]): Block[] {
    const start = messages.findLastIndex((m) => m.role === 'user' && blocks(m).some((b) => b.type === 'text'));
    const asked = blocks(messages[start]).map((b) => (b.type === 'text' ? b.text : '')).join(' ');
    const results = new Map<string, Record<string, any> | string>();
    const names = new Map<string, string>();
    for (const block of messages.slice(start + 1).flatMap(blocks)) {
      if (block.type === 'tool_use') names.set(block.id, block.name);
      if (block.type === 'tool_result') {
        const text = String(block.content);
        results.set(names.get(block.tool_use_id)!, block.is_error ? text : JSON.parse(text));
      }
    }
    for (const result of results.values()) if (typeof result === 'string') return [say(`That did not work: ${result}`)];
    const got = (name: string) => results.get(name) as Record<string, any> | undefined;

    const status = /proposal\D{0,10}(\d+)/i.exec(asked);
    if (status) {
      const proposal = got('get_proposal');
      return proposal ? [say(`Proposal ${proposal.proposalId}, ${proposal.amount} for order ${proposal.orderId}: ${proposal.meaning}`
        + (proposal.decisionNote ? ` The note says: “${proposal.decisionNote}”` : ''))] : [use('get_proposal', { proposalId: Number(status[1]) })];
    }

    const orderId = Number(/\b(1\d{3})\b/.exec(asked)?.[1]);
    const prepared = CASES[orderId];
    if (!prepared) return [say(HELP)];
    const list = got('list_tickets');
    if (!list) return [say(`I'll look for the ticket about order ${orderId}.`), use('list_tickets', {})];
    const ticketId = list.tickets.find((t: { orderId: number }) => t.orderId === orderId)?.id;
    if (!ticketId) return [say(`I found no ticket about order ${orderId}.`)];
    if (!got('get_ticket')) return [use('get_ticket', { ticketId }), use('get_order', { orderId })];
    const outcome = got('propose_refund') ?? got('propose_cancellation');
    if (!outcome) {
      const { amountCents, reason } = prepared;
      return amountCents === undefined
        ? [say('The order has not been shipped, so I can propose to cancel it.'), use('propose_cancellation', { orderId, reason, ticketId })]
        : [say('I have what I need and will propose a refund.'), use('propose_refund', { orderId, amountCents, reason, ticketId })];
    }
    const rules = outcome.rules.join(' ');
    switch (outcome.status) {
      case 'EXECUTED': return [say(`Done: ${outcome.amount} was refunded for order ${orderId}. ${rules}`)];
      case 'PENDING': return [say(`I proposed ${outcome.amount} for order ${orderId}. Nothing has been refunded yet: it waits for a person. ${rules}`)];
      default: return [say(`The shop's rules blocked ${outcome.amount} for order ${orderId}. ${rules} Nothing was refunded.`)];
    }
  }
}

const say = (text: string): Block => ({ type: 'text', text });
const use = (name: string, input: Record<string, unknown>): Block =>
  ({ type: 'tool_use', id: `demo_${crypto.randomUUID()}`, name, input });
