import { AuditService } from '../audit/audit.service.js';
import { newSecret } from '../common/secrets.js';
import { AgentTokensService } from '../mcp/agent-tokens.service.js';
import { connect } from './database.module.js';
import { addDemoData } from './demo-data.js';
import { users } from './schema.js';
import { eq } from 'drizzle-orm';

const { db, pool } = connect();
if ((await db.select().from(users).limit(1)).length) {
  console.log('The database already has users. Nothing was added.');
} else {
  const password = newSecret().slice(0, 16);
  const people = await addDemoData(db, password);
  const [admin] = await db.select().from(users).where(eq(users.role, 'ADMIN'));
  const { token } = await new AgentTokensService(db, new AuditService(db)).create(admin, 'demo agent');
  console.log('Demo shop added. Sign in as:');
  for (const { email, role } of people) console.log(`  ${role.padEnd(8)} ${email}`);
  console.log(`Password for all of them: ${password}`);
  console.log(`Agent token for MCP clients (shown only now): ${token}`);
}
await pool.end();
