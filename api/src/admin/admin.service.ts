import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { requirePerson } from '../auth/access.js';
import type { Person } from '../auth/auth.service.js';
import { hashPassword } from '../common/secrets.js';
import { DB, type Db } from '../db/database.module.js';
import { policy, sessions, users, type Policy, type Role } from '../db/schema.js';

const visible = { id: users.id, email: users.email, name: users.name, role: users.role, active: users.active };

@Injectable()
export class AdminService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  async setPolicy(person: Person, { version, ...next }: Omit<Policy, 'id'>) {
    return this.db.transaction(async (tx) => {
      const [{ id: _, version: current, ...before }] = await tx.select().from(policy).for('update');
      await requirePerson(tx, person.id, 'ADMIN');
      if (version !== current) throw new ConflictException('Somebody else changed the limits meanwhile. Reload the page and try again.');
      const [saved] = await tx.update(policy).set({ ...next, version: current + 1 }).returning();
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
      const [saved] = await tx.insert(users).values({ ...rest, passwordHash, mustChangePassword: true }).onConflictDoNothing().returning(visible);
      if (!saved) throw new ConflictException('Somebody already uses this email address.');
      await this.audit.record(tx, person.email, 'user_added', rest);
      return saved;
    });
  }

  /** For a forgotten password. The person has to choose their own at the next sign-in. */
  async resetPassword(person: Person, id: number, password: string) {
    const passwordHash = await hashPassword(password);
    await this.db.transaction(async (tx) => {
      await tx.select().from(users).where(eq(users.role, 'ADMIN')).orderBy(users.id).for('update');
      await requirePerson(tx, person.id, 'ADMIN');
      const [saved] = await tx.update(users).set({ passwordHash, mustChangePassword: true }).where(eq(users.id, id)).returning(visible);
      if (!saved) throw new NotFoundException('There is no such user.');
      await tx.delete(sessions).where(eq(sessions.userId, id));
      await this.audit.record(tx, person.email, 'password_reset', { email: saved.email });
    });
  }

  async changeUser(person: Person, id: number, change: { role?: Role; active?: boolean }) {
    return this.db.transaction(async (tx) => {
      // All admins are locked first, so two of them cannot remove each other at the same moment.
      await tx.select().from(users).where(eq(users.role, 'ADMIN')).orderBy(users.id).for('update');
      await requirePerson(tx, person.id, 'ADMIN');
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
