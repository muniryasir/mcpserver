import { HttpException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { and, eq, gt, lt } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { checkPassword, hashPassword, newSecret, sha256 } from '../common/secrets.js';
import { config } from '../config.js';
import { DB, type Db } from '../db/database.module.js';
import { sessions, users, type Role, type User } from '../db/schema.js';

export type Person = Pick<User, 'id' | 'email' | 'name' | 'role'>;

const RANK: Record<Role, number> = { VIEWER: 0, SUPPORT: 1, MANAGER: 2, ADMIN: 3 };
export const atLeast = (role: Role, needed: Role) => RANK[role] >= RANK[needed];

const MAX_FAILURES = 8;
const FAILURE_WINDOW_MS = 15 * 60_000;

@Injectable()
export class AuthService {
  private readonly failures = new Map<string, { count: number; until: number }>();
  /** Checked when the address is unknown, so that both cases take the same time. */
  private readonly decoy = hashPassword(newSecret());

  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  async signIn(email: string, password: string, ip: string): Promise<{ token: string; person: Person }> {
    const address = email.trim().toLowerCase();
    const key = `${ip} ${address}`;
    const now = Date.now();
    for (const [k, f] of this.failures) if (f.until < now) this.failures.delete(k);
    const failure = this.failures.get(key) ?? { count: 0, until: now + FAILURE_WINDOW_MS };
    if (failure.count >= MAX_FAILURES) throw new HttpException('Too many attempts. Try again in 15 minutes.', 429);
    failure.count += 1; // Counted before the slow check, so parallel guesses count too.
    this.failures.set(key, failure);

    const [user] = await this.db.select().from(users).where(eq(users.email, address));
    const correct = await checkPassword(password, user?.passwordHash ?? (await this.decoy));
    if (!user || !correct || !user.active) throw new UnauthorizedException('Wrong email address or password.');
    this.failures.delete(key);

    const token = newSecret();
    await this.db.transaction(async (tx) => {
      await tx.delete(sessions).where(lt(sessions.expiresAt, new Date()));
      await tx.insert(sessions).values({
        tokenHash: sha256(token), userId: user.id, expiresAt: new Date(now + config.sessionHours * 3_600_000),
      });
      await this.audit.record(tx, user.email, 'signed_in');
    });
    return { token, person: this.person(user) };
  }

  async signOut(token: string) {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }

  /** Read on every request, so a changed role or a closed account counts at once. */
  async fromSession(token: string): Promise<Person | null> {
    const [row] = await this.db.select({ user: users }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)));
    return row ? this.person(row.user) : null;
  }

  private person({ id, email, name, role }: User): Person {
    return { id, email, name, role };
  }
}
