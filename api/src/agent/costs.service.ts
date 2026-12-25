import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { dollars } from '../common/money.js';
import { DB, type Db } from '../db/database.module.js';
import { modelCalls, policy, users } from '../db/schema.js';
import { MAX_OUTPUT_TOKENS, MODEL, type Model, ModelProblem, type ModelReply, type ModelRequest } from './model.js';

const DAY = 86_400_000;
/** A token is at least one byte, so this many bytes stay below 100,000 tokens, where Haiku becomes more expensive. */
const MAX_REQUEST_BYTES = 90_000;
/** Room for what the API adds to a request with tools. */
const EXTRA_TOKENS = 1_000;

const startOfDay = (now = new Date()) => new Date(Math.floor(now.getTime() / DAY) * DAY);
const spent = sql<string>`coalesce(sum(${modelCalls.costMicros}), 0)`;

@Injectable()
export class CostsService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(MODEL) private readonly model: Model) {}

  /**
   * Calls the model only if the day's budget covers the most this call can cost. That amount is set aside first and
   * replaced by the real cost afterwards, so calls at the same moment cannot pass the limit together.
   */
  async call(conversationId: number, userId: number, request: ModelRequest): Promise<ModelReply> {
    const bytes = Buffer.byteLength(JSON.stringify(request));
    if (bytes > MAX_REQUEST_BYTES) throw new ModelProblem('This conversation has become too long. Start a new one.', false);
    const most = this.cost(bytes + EXTRA_TOKENS, MAX_OUTPUT_TOKENS);
    const id = await this.db.transaction(async (tx) => {
      const [{ agentDailyBudgetCents }] = await tx.select().from(policy).for('update');
      const [today] = await tx.select({ spent }).from(modelCalls)
        .where(and(eq(modelCalls.simulated, this.model.simulated), gte(modelCalls.createdAt, startOfDay())));
      if (agentDailyBudgetCents === 0) throw new ModelProblem('An admin has turned the agent off: its daily budget is $0.', false);
      if (Number(today.spent) + most > agentDailyBudgetCents * 10_000) {
        throw new ModelProblem(`The agent's budget for today (${dollars(agentDailyBudgetCents)}) is used up. It starts again at midnight UTC, or an admin can raise it.`, false);
      }
      const [row] = await tx.insert(modelCalls).values({
        conversationId, userId, model: this.model.name, simulated: this.model.simulated, costMicros: most, createdAt: new Date(),
      }).returning({ id: modelCalls.id });
      return row.id;
    });
    try {
      const reply = await this.model.reply(request);
      const { inputTokens, outputTokens } = reply;
      await this.db.update(modelCalls)
        .set({ settled: true, inputTokens, outputTokens, costMicros: this.cost(inputTokens, outputTokens) }).where(eq(modelCalls.id, id));
      return reply;
    } catch (error) {
      // If the call may have been billed, the amount set aside stays counted.
      if (error instanceof ModelProblem && !error.billed) await this.db.delete(modelCalls).where(eq(modelCalls.id, id));
      throw error;
    }
  }

  async overview() {
    const mode = eq(modelCalls.simulated, this.model.simulated);
    const today = startOfDay();
    const day = sql<string>`to_char(${modelCalls.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
    const numbers = {
      calls: sql<number>`count(*)::int`, inputTokens: sql<number>`sum(${modelCalls.inputTokens})::int`,
      outputTokens: sql<number>`sum(${modelCalls.outputTokens})::int`, costMicros: sql<number>`sum(${modelCalls.costMicros})::float8`,
    };
    const since = new Date(today.getTime() - 13 * DAY);
    const [[rules], [sum], days, people] = await Promise.all([
      this.db.select().from(policy),
      this.db.select({ spent }).from(modelCalls).where(and(mode, gte(modelCalls.createdAt, today))),
      this.db.select({ day, ...numbers }).from(modelCalls).where(and(mode, gte(modelCalls.createdAt, since))).groupBy(day).orderBy(desc(day)),
      this.db.select({ name: users.name, ...numbers }).from(modelCalls).innerJoin(users, eq(users.id, modelCalls.userId))
        .where(and(mode, gte(modelCalls.createdAt, since))).groupBy(users.id).orderBy(desc(numbers.costMicros)),
    ]);
    return {
      demo: this.model.simulated, model: this.model.name, price: this.model.price,
      budgetMicros: rules.agentDailyBudgetCents * 10_000, todayMicros: Number(sum.spent),
      resetsAt: new Date(today.getTime() + DAY), days, people,
    };
  }

  /** Dollars per million tokens are the same number as millionths of a dollar per token. */
  private cost(inputTokens: number, outputTokens: number) {
    return Math.ceil(inputTokens * this.model.price.input + outputTokens * this.model.price.output);
  }
}
