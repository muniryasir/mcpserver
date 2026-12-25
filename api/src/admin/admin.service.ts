import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import type { Person } from '../auth/auth.service.js';
import { hashPassword } from '../common/secrets.js';
import { DB, type Db } from '../db/database.module.js';
import { policy, sessions, users, type Policy, type Role } from '../db/schema.js';

const visible = { id: users.id, email: users.email, name: users.name, role: users.role, active: users.active };

@Injectable()
export class AdminService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  async setPolicy(person: Person, next: Omit<Policy, 'id'>) {
    return this.db.transaction(async (tx) => {
      const [{ id: _, ...before }] = await tx.select().from(policy).for('update');
      const [saved] = await tx.update(policy).set(next).returning();
      await this.audit.record(tx, person.email, 'policy_changed', { before, after: next });
      return saved;
    });
  }

  listUsers() {
    return this.db.select(visible).from(users).orderBy(users.id);
  }

  async addUser(person: Person, user: { email: string; name: string; role: Role; password: string }) {
    const { password, ...rest } = user;
    const passwordHash = await hashPassword(password);
    return this.db.transaction(async (tx) => {
      const [saved] = await tx.insert(users).values({ ...rest, passwordHash }).onConflictDoNothing().returning(visible);
      if (!saved) throw new ConflictException('Somebody already uses this email address.');
      await this.audit.record(tx, person.email, 'user_added', rest);
      return saved;
    });
  }

  async changeUser(person: Person, id: number, change: { role?: Role; active?: boolean }) {
    return this.db.transaction(async (tx) => {
      // All admins are locked first, so two of them cannot remove each other at the same moment.
      await tx.select().from(users).where(eq(users.role, 'ADMIN')).orderBy(users.id).for('update');
      const [before] = await tx.select(visible).from(users).where(eq(users.id, id)).for('update');
      if (!before) throw new NotFoundException('There is no such user.');
      const after = { ...before, ...change };
      if (before.role === 'ADMIN' && before.active && (after.role !== 'ADMIN' || !after.active)) {
        const others = await tx.select().from(users).where(and(eq(users.role, 'ADMIN'), eq(users.active, true), ne(users.id, id)));
        if (!others.length) throw new ConflictException('This is the last admin.');
      }
      const [saved] = await tx.update(users).set({ role: after.role, active: after.active }).where(eq(users.id, id)).returning(visible);
      if (!after.active) await tx.delete(sessions).where(eq(sessions.userId, id));
      await this.audit.record(tx, person.email, 'user_changed', { email: before.email, change });
      return saved;
    });
  }
}
