import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect } from './database.module.js';

const { db, pool } = connect();
await migrate(db, { migrationsFolder: 'drizzle' });
await pool.end();
console.log('Database is up to date.');
