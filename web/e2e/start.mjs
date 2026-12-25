/** Empties the test database, adds the demo shop and starts the server. The sign-in details go to e2e/.state.json. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!new URL(url).pathname.endsWith('_test')) throw new Error('The name of the test database must end in _test.');
const client = new pg.Client(url);
await client.connect();
await client.query('drop schema public cascade; drop schema if exists drizzle cascade; create schema public');
await client.end();

process.chdir(new URL('../../api', import.meta.url).pathname);
const run = (file) => execFileSync('node', [file], { encoding: 'utf8' });
run('dist/db/migrate.js');
const output = run('dist/db/demo.js');
writeFileSync(new URL('.state.json', import.meta.url), JSON.stringify({
  password: /Password.*: (\S+)/.exec(output)[1], token: /cs_agent_\S+/.exec(output)[0],
}));
await import('../../api/dist/main.js');
