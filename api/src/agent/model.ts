import Anthropic, { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import type { ContentBlock, MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import { config } from '../config.js';
import { DemoModel } from './demo-model.js';

export type ModelRequest = { system: string; messages: MessageParam[]; tools: Tool[] };
export type ModelReply = {
  content: ContentBlock[];
  /** Cut off or refused replies are not `complete`: their tool calls must not run. */
  complete: boolean;
  inputTokens: number;
  outputTokens: number;
};

/** The one place that knows which AI answers. Another provider needs a class with these members. */
export interface Model {
  readonly name: string;
  readonly simulated: boolean;
  /** US dollars per million tokens. */
  readonly price: { input: number; output: number };
  reply(request: ModelRequest): Promise<ModelReply>;
}

export const MODEL = Symbol('MODEL');
export const MAX_OUTPUT_TOKENS = 4096;

/** From https://platform.claude.com/docs/en/about-claude/pricing, 25 December 2026. For prompts up to 100,000 tokens. */
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
};

/** A problem the person can act on. `billed` is false when the call certainly cost nothing. */
export class ModelProblem extends Error {
  constructor(message: string, readonly billed: boolean) {
    super(message);
  }
}

export class ClaudeModel implements Model {
  readonly simulated = false;
  readonly price;
  private readonly client: Anthropic;

  constructor(apiKey: string, readonly name: string, baseURL?: string) {
    const price = PRICES[name];
    if (!price) throw new Error(`AGENT_MODEL must be one of ${Object.keys(PRICES).join(', ')}: the cost limit needs a known price.`);
    this.price = price;
    // No automatic retries: each would be a second paid call against one reservation.
    this.client = new Anthropic({ apiKey, baseURL, timeout: 60_000, maxRetries: 0 });
  }

  async reply({ system, messages, tools }: ModelRequest): Promise<ModelReply> {
    try {
      const reply = await this.client.messages.create({ model: this.name, max_tokens: MAX_OUTPUT_TOKENS, system, messages, tools });
      const { usage } = reply;
      return {
        content: reply.content,
        complete: reply.stop_reason === 'end_turn' || reply.stop_reason === 'tool_use',
        inputTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
      };
    } catch (error) {
      if (error instanceof APIConnectionError) throw new ModelProblem('Claude did not answer. Check the connection and try again.', true);
      if (!(error instanceof APIError)) throw error;
      if (error.status === 401 || error.status === 403) throw new ModelProblem('Claude did not accept the API key. Check ANTHROPIC_API_KEY.', false);
      if (error.status === 429) throw new ModelProblem('Too many requests to Claude at the moment. Wait a minute and try again.', false);
      if (error.status === 400) throw new ModelProblem('Claude did not accept the request. Check that the API account has credit, or start a new conversation.', false);
      throw new ModelProblem('Claude is not available at the moment. Try again later.', (error.status ?? 500) >= 500);
    }
  }
}

export const chooseModel = (): Model =>
  config.anthropicKey ? new ClaudeModel(config.anthropicKey, config.agentModel) : new DemoModel();
