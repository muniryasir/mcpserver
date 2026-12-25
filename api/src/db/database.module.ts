import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { config } from '../config.js';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const DB = Symbol('DB');
const POOL = Symbol('POOL');

export function connect(url = config.databaseUrl) {
  const pool = new pg.Pool({ connectionString: url });
  return { pool, db: drizzle(pool, { schema }) as Db };
}

@Global()
@Module({
  providers: [
    { provide: POOL, useFactory: () => connect() },
    { provide: DB, inject: [POOL], useFactory: (c: ReturnType<typeof connect>) => c.db },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly connection: ReturnType<typeof connect>) {}

  async onApplicationShutdown() {
    await this.connection.pool.end();
  }
}
