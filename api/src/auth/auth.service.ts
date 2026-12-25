import { HttpException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { and, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { checkPassword, hashPassword, newSecret, sha256 } from '../common/secrets.js';
import { config } from '../config.js';
import { DB, type Db } from '../db/database.module.js';
import { sessions, users, type User } from '../db/schema.js';

export type Person = Pick<User, 'id' | 'email' | 'name' | 'role' | 'mustChangePassword'>;

const WINDOW_MS = 15 * 60_000;
const FAILURES_PER_ACCOUNT = 8;
const FAILURES_PER_ADDRESS = 40;
/** Each check takes a tenth of a second of work on purpose, so only a few may wait. */
const CHECKS_AT_ONCE = 16;

/** Counts within 15 minutes. Held in memory: a restart forgives everybody. */
class Counter {
  private readonly counts = new Map<string, { count: number; until: number }>();

  constructor(private readonly most: number) {}

  get(key: string) {
    const entry = this.counts.get(key);
    return entry && entry.until > Date.now() ? entry.count : 0;
  }

  full(key: string) {
    return this.get(key) >= this.most;
  }

  add(key: string, by: number) {
    const now = Date.now();
    for (const [k, entry] of this.counts) if (entry.until <= now) this.counts.delete(k);
    const entry = this.counts.get(key) ?? { count: 0, until: now + WINDOW_MS };
    entry.count += by;
    if (entry.count > 0) this.counts.set(key, entry);
    else this.counts.delete(key);
  }
}

@Injectable()
export class AuthService {
  private readonly perAccount = new Counter(FAILURES_PER_ACCOUNT);
  private readonly perAddress = new Counter(FAILURES_PER_ADDRESS);
  private checks = 0;
  /** Checked when the address is unknown, so that both cases take the same time. */
  private readonly decoy = hashPassword(newSecret());

  constructor(@Inject(DB) private readonly db: Db, @Inject(AuditService) private readonly audit: AuditService) {}

  async signIn(email: string, password: string, ip: string): Promise<{ token: string; person: Person }> {
    const address = email.trim().toLowerCase();
    const [user] = await this.db.select().from(users).where(eq(users.email, address));
    const correct = await this.check(user, password, `${ip} ${address}`, ip);
    if (!user || !correct || !user.active) throw new UnauthorizedException('Wrong email address or password.');

    const token = newSecret();
    const now = Date.now();
    const person = await this.db.transaction(async (tx) => {
      // Read again under a lock: the account may have been closed or its password changed during the check.
      const [current] = await tx.select().from(users)
        .where(and(eq(users.id, user.id), eq(users.active, true), eq(users.passwordHash, user.passwordHash))).for('share');
      if (!current) throw new UnauthorizedException('Wrong email address or password.');
      const old = tx.select({ hash: sessions.tokenHash }).from(sessions).where(lt(sessions.expiresAt, new Date()))
        .for('update', { skipLocked: true });
      await tx.delete(sessions).where(inArray(sessions.tokenHash, old));
      await tx.insert(sessions).values({
        tokenHash: sha256(token), userId: user.id, expiresAt: new Date(now + config.sessionHours * 3_600_000),
      });
      await this.audit.record(tx, user.email, 'signed_in');
      return this.person(current);
    });
    return { token, person };
  }

  async signOut(token: string) {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }

  /** Ends every other session of the person, in case somebody else knew the old password. */
  async changePassword(person: Person, token: string, current: string, next: string, ip: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, person.id));
    if (!(await this.check(user, current, `${ip} ${person.email}`, ip))) throw new HttpException('The current password is wrong.', 400);
    if (current === next) throw new HttpException('Choose a password that is different from the current one.', 400);
    const passwordHash = await hashPassword(next);
    await this.db.transaction(async (tx) => {
      const changed = await tx.update(users).set({ passwordHash, mustChangePassword: false })
        .where(and(eq(users.id, person.id), eq(users.passwordHash, user.passwordHash))).returning({ id: users.id });
      if (!changed.length) throw new HttpException('The password was changed meanwhile. Sign in again.', 409);
      await tx.delete(sessions).where(and(eq(sessions.userId, person.id), ne(sessions.tokenHash, sha256(token))));
      await this.audit.record(tx, person.email, 'password_changed');
    });
  }

  /** Read on every request, so a changed role or a closed account counts at once. */
  async fromSession(token: string): Promise<Person | null> {
    const [row] = await this.db.select({ user: users }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)));
    return row ? this.person(row.user) : null;
  }

  private async check(user: User | undefined, password: string, account: string, ip: string): Promise<boolean> {
    if (this.perAccount.full(account) || this.perAddress.full(ip)) {
      throw new HttpException('Too many attempts. Try again in 15 minutes.', 429);
    }
    if (this.checks >= CHECKS_AT_ONCE) throw new HttpException('Too many people are signing in. Try again in a moment.', 429);
    // Counted before the slow check, so parallel guesses count too.
    this.perAccount.add(account, 1);
    this.perAddress.add(ip, 1);
    this.checks += 1;
    try {
      const correct = await checkPassword(password, user?.passwordHash ?? (await this.decoy));
      if (user && correct) {
        this.perAccount.add(account, -this.perAccount.get(account));
        this.perAddress.add(ip, -1);
      }
      return !!user && correct;
    } finally {
      this.checks -= 1;
    }
  }

  private person({ id, email, name, role, mustChangePassword }: User): Person {
    return { id, email, name, role, mustChangePassword };
  }
}
