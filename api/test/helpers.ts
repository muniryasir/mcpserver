import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { DemoModel } from '../src/agent/demo-model.js';
import { MODEL, type Model } from '../src/agent/model.js';
import { AppModule } from '../src/app.module.js';
import { DB, type Db } from '../src/db/database.module.js';
import { appOptions, setUp } from '../src/setup.js';
import { addDemoData } from '../src/db/demo-data.js';

const PASSWORD = 'only-for-the-tests';

export class TestShop {
  private readonly clients: Client[] = [];
  private constructor(readonly app: INestApplication, readonly db: Db, readonly url: string) {}

  static async open(model: Model = new DemoModel()) {
    const module = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(MODEL).useValue(model).compile();
    const app = module.createNestApplication<NestExpressApplication>({ ...appOptions, logger: false });
    setUp(app);
    const db = app.get<Db>(DB);
    const [{ name }] = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows;
    if (!name.endsWith('_test')) throw new Error('The tests empty the database, so its name must end in _test.');
    await db.execute(sql`drop schema public cascade`);
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    await migrate(db, { migrationsFolder: 'drizzle' });
    await addDemoData(db, PASSWORD);
    await app.listen(0, '127.0.0.1');
    return new TestShop(app, db, `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
  }

  async close() {
    for (const client of this.clients) await client.close();
    await this.app.close();
  }

  /** A signed-in browser. */
  async as(name: 'ada' | 'marco' | 'sofia' | 'theo') {
    const browser = request.agent(this.url);
    await browser.post('/api/session').send({ email: `${name}@juniper.example`, password: PASSWORD }).expect(200);
    return browser;
  }

  async token(name = 'test agent'): Promise<{ id: number; token: string }> {
    return (await (await this.as('ada')).post('/api/agent-tokens').send({ name }).expect(201)).body;
  }

  async mcp(token: string, mode: 'auto' | 'legacy' = 'auto') {
    const client = new Client({ name: 'tests', version: '1.0.0' }, { versionNegotiation: { mode } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${this.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }));
    this.clients.push(client);
    return new Agent(client);
  }
}

let key = 0;
export class Agent {
  constructor(readonly client: Client) {}

  async call(name: string, args: Record<string, unknown> = {}) {
    const result = await this.client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    return { error: result.isError ? text : null, data: (result.structuredContent ?? {}) as Record<string, any> };
  }

  refund(orderId: number, amountCents: number, more: Record<string, unknown> = {}) {
    return this.call('propose_refund', {
      orderId, amountCents, reason: 'The customer asked for it back.', requestKey: `test-key-${++key}`, ...more,
    });
  }
}
