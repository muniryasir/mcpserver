import { DatePipe } from '@angular/common';
import { HttpClient, httpResource } from '@angular/common/http';
import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom, type Observable } from 'rxjs';
import { Session } from '../session';
import { type AgentToken, type Policy, problemOf, type Role, roleName, ROLES, type User } from '../types';

type NumberKey = Exclude<keyof Policy, 'secondPerson' | 'version'>;
type PolicyField = { key: NumberKey; name: string; hint: string; money: boolean };

const FIELDS: PolicyField[] = [
  { key: 'autoApproveCents', name: 'Without approval, per order', hint: 'US dollars, all refunds of an order together', money: true },
  { key: 'autoDailyCents', name: 'Without approval, per day', hint: 'US dollars, for the whole shop', money: true },
  { key: 'supportLimitCents', name: 'Support approves up to', hint: 'US dollars per order', money: true },
  { key: 'managerLimitCents', name: 'Managers approve up to', hint: 'US dollars per order. Admins approve more', money: true },
  { key: 'refundWindowDays', name: 'Refund window', hint: 'Days after the order', money: false },
  { key: 'proposalHours', name: 'Proposals expire after', hint: 'Hours without a decision', money: false },
  { key: 'agentDailyBudgetCents', name: 'Budget of the built-in agent, per day', hint: 'US dollars for the AI model. 0 turns the agent off', money: true },
];

@Component({
  selector: 'app-settings',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page">
      <h1>Settings</h1>
      <div aria-live="polite" class="message">
        @if (loadProblem(); as p) { <p class="problem">{{ p }}</p> }
        @if (problem()) { <p class="problem">{{ problem() }}</p> } @else if (saved()) { <p class="good">{{ saved() }}</p> }
      </div>

      <section aria-labelledby="limits">
        <h2 id="limits">Limits</h2>
        @if (values(); as v) {
          <form class="sheet grid" (ngSubmit)="savePolicy()">
            @for (f of fields; track f.key) {
              <label>{{ f.name }} <input type="number" min="0" [step]="f.money ? 0.01 : 1" [name]="f.key" [(ngModel)]="v[f.key]"><small>{{ f.hint }}</small></label>
            }
            <label class="wide check"><input type="checkbox" name="secondPerson" [(ngModel)]="secondPerson"><span>Require a second person<small>Whoever asks the built-in agent for something cannot approve it</small></span></label>
            <div class="wide"><button class="main" [disabled]="busy()">Save the limits</button></div>
          </form>
        }
      </section>

      <section aria-labelledby="people">
        <h2 id="people">People</h2>
        @if (users.hasValue()) {
          <div class="sheet scroll">
            <table>
              <thead><tr><th>Name</th><th>Email address</th><th>Role</th><th></th></tr></thead>
              <tbody>
                @for (u of users.value(); track u.id) {
                  <tr>
                    <td>{{ u.name }}</td><td>{{ u.email }}</td>
                    <td>
                      <select [attr.aria-label]="'Role of ' + u.name" [disabled]="busy()" (change)="changeRole(u, $event)">
                        @for (r of roles; track r) { <option [value]="r" [selected]="r === u.role">{{ roleName[r] }}</option> }
                      </select>
                    </td>
                    <td class="right">
                      <button type="button" [disabled]="busy()" (click)="resetting.set(u)">New password<span class="hidden"> for {{ u.name }}</span></button>
                      <button type="button" [class.refuse]="u.active" [disabled]="busy()" (click)="toggle(u)">{{ u.active ? 'Close account' : 'Reopen account' }}<span class="hidden"> of {{ u.name }}</span></button></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        @if (resetting(); as u) {
          <form class="fresh" (ngSubmit)="resetPassword(u)">
            <label>New password for {{ u.name }} <input name="reset" type="password" autocomplete="new-password" [(ngModel)]="resetTo"><small>At least 12 characters. It signs {{ u.name }} out, who then chooses another one</small></label>
            <button class="main" [disabled]="busy() || !resetTo()">Set the password</button>
            <button type="button" (click)="resetting.set(null)">Cancel</button>
          </form>
        }
        <details class="sheet">
          <summary>Add a person</summary>
          <form class="grid" (ngSubmit)="addUser()">
            <label>Name <input name="name" required maxlength="100" [(ngModel)]="newUser.name"></label>
            <label>Email address <input name="email" type="email" required autocomplete="off" [(ngModel)]="newUser.email"></label>
            <label>Role <select name="role" [(ngModel)]="newUser.role">@for (r of roles; track r) { <option [value]="r">{{ roleName[r] }}</option> }</select></label>
            <label>First password <input name="password" type="password" required autocomplete="new-password" [(ngModel)]="newUser.password"><small>At least 12 characters. The person chooses their own when they first sign in</small></label>
            <div class="wide"><button class="main" [disabled]="busy()">Add the person</button></div>
          </form>
        </details>
      </section>

      <section aria-labelledby="agents">
        <h2 id="agents">Agent tokens</h2>
        <p class="soft">An AI client needs a token to connect. It can look things up and propose, never approve.</p>
        @if (fresh(); as f) {
          <div class="fresh">
            <label>Token for “{{ f.name }}”. Copy it now, it is not shown again. <input readonly [value]="f.token" (focus)="select($event)"></label>
            <button type="button" (click)="copy(f.token)">{{ copied() ? 'Copied' : 'Copy the token' }}</button>
          </div>
        }
        @if (tokens.hasValue()) {
          <div class="sheet scroll">
            <table>
              <thead><tr><th>Name</th><th>Created</th><th>Last used</th><th></th></tr></thead>
              <tbody>
                @for (t of tokens.value(); track t.id) {
                  <tr>
                    <td>{{ t.name }}</td><td>{{ t.createdAt | date: 'd MMM y' }}</td>
                    <td>{{ t.lastUsedAt ? (t.lastUsedAt | date: 'd MMM y, HH:mm') : 'Never' }}</td>
                    <td class="right">
                      @if (t.revokedAt) { <span class="soft">Revoked</span> }
                      @else if (revoking() === t.id) {
                        <button type="button" class="refuse" [disabled]="busy()" (click)="revoke(t)">Revoke “{{ t.name }}” for good</button>
                        <button type="button" (click)="revoking.set(null)">Keep</button>
                      } @else { <button type="button" class="refuse" (click)="revoking.set(t.id)">Revoke<span class="hidden"> {{ t.name }}</span></button> }
                    </td>
                  </tr>
                } @empty { <tr><td colspan="4">No agent can connect yet. Create a token below.</td></tr> }
              </tbody>
            </table>
          </div>
        }
        <form class="inline" (ngSubmit)="createToken()">
          <label>Name of the new token <input name="tokenName" maxlength="60" placeholder="Claude on my laptop" [(ngModel)]="tokenName"></label>
          <button class="main" [disabled]="busy() || !tokenName().trim()">Create token</button>
        </form>
      </section>
    </div>
  `,
  styles: `
    section { display: grid; gap: 0.9rem; margin-top: 0.75rem; min-width: 0; }
    .message:empty { display: none; }
    .good { background: var(--safety); color: var(--done); padding: 0.75rem 1rem; border-left: 4px solid var(--done); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr)); gap: 1.25rem 2rem; padding: 1.5rem; align-items: start; }
    .wide { grid-column: 1 / -1; }
    .check { display: flex; gap: 0.75rem; align-items: start; }
    .check input { width: 1.3rem; min-height: 1.3rem; margin: 0.1rem 0 0; accent-color: var(--stamp); }
    .check small { display: block; }
    td select { width: auto; }
    td { vertical-align: middle; }
    td button { white-space: nowrap; margin: 0.15rem 0 0.15rem 0.4rem; }
    summary { padding: 0.9rem 1.5rem; cursor: pointer; font-weight: 600; color: var(--stamp); }
    .inline, .fresh { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: end; }
    .inline label, .fresh label { flex: 1 1 18rem; max-width: 34rem; }
    .fresh { background: var(--wait-tint); padding: 1.25rem 1.5rem; }
    .fresh label { max-width: none; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  `,
})
export default class Settings {
  protected readonly fields = FIELDS;
  protected readonly roles = ROLES;
  protected readonly roleName = roleName;
  protected readonly policy = httpResource<Policy>(() => '/api/policy');
  protected readonly users = httpResource<User[]>(() => '/api/users');
  protected readonly tokens = httpResource<AgentToken[]>(() => '/api/agent-tokens');
  /** The limits as people type them: dollars, days and hours. */
  protected readonly values = linkedSignal(() => {
    if (!this.policy.hasValue()) return null;
    const p = this.policy.value();
    return Object.fromEntries(FIELDS.map((f) => [f.key, f.money ? p[f.key] / 100 : p[f.key]])) as Record<NumberKey, number | null>;
  });
  protected readonly secondPerson = linkedSignal(() => this.policy.hasValue() && this.policy.value().secondPerson);
  protected newUser = { name: '', email: '', role: 'SUPPORT' as Role, password: '' };
  protected readonly resetting = signal<User | null>(null);
  protected readonly resetTo = signal('');
  protected readonly loadProblem = computed(() => {
    const error = this.policy.error() ?? this.users.error() ?? this.tokens.error();
    return error ? `Some settings could not be loaded. ${problemOf(error)}` : '';
  });
  protected readonly tokenName = signal('');
  protected readonly fresh = signal<{ name: string; token: string } | null>(null);
  protected readonly copied = signal(false);
  protected readonly revoking = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly problem = signal('');
  protected readonly saved = signal('');
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);

  protected async savePolicy() {
    const values = this.values()!;
    if (FIELDS.some((f) => values[f.key] === null)) {
      this.saved.set('');
      this.problem.set('Fill in every limit.');
      return;
    }
    const body = Object.fromEntries(FIELDS.map((f) => [f.key, f.money ? Math.round(values[f.key]! * 100) : values[f.key]]));
    if (await this.send(this.http.put('/api/policy', { ...body, secondPerson: this.secondPerson(), version: this.policy.value()!.version }), 'The limits are saved.')) this.policy.reload();
  }

  protected async changeRole(user: User, event: Event) {
    const select = event.target as HTMLSelectElement;
    const role = select.value as Role;
    if (!(await this.send(this.http.patch(`/api/users/${user.id}`, { role }), `${user.name} is now ${roleName[role].toLowerCase()}.`))) {
      select.value = user.role;
      return;
    }
    await this.refreshPeople(user);
  }

  protected async toggle(user: User) {
    const active = !user.active;
    if (await this.send(this.http.patch(`/api/users/${user.id}`, { active }),
      `The account of ${user.name} is ${active ? 'open again' : 'closed'}.`)) await this.refreshPeople(user);
  }

  protected async resetPassword(user: User) {
    const done = await this.send(this.http.post(`/api/users/${user.id}/password`, { password: this.resetTo() }), `${user.name} has a new password.`);
    if (done === false) return;
    this.resetting.set(null);
    this.resetTo.set('');
    if (user.id === this.session.person()?.id) location.assign('/');
  }

  protected async addUser() {
    if (await this.send(this.http.post('/api/users', this.newUser), `${this.newUser.name} can now sign in.`)) {
      this.newUser = { name: '', email: '', role: 'SUPPORT', password: '' };
      this.users.reload();
    }
  }

  protected async createToken() {
    const created = await this.send(
      this.http.post<{ name: string; token: string }>('/api/agent-tokens', { name: this.tokenName() }), 'The token is ready.');
    if (!created) return;
    this.fresh.set(created);
    this.copied.set(false);
    this.tokenName.set('');
    this.tokens.reload();
  }

  protected async revoke(token: AgentToken) {
    const done = await this.send(this.http.delete(`/api/agent-tokens/${token.id}`), `The token “${token.name}” no longer works.`);
    if (done === false) return;
    this.revoking.set(null);
    this.tokens.reload();
  }

  protected select(event: Event) {
    (event.target as HTMLInputElement).select();
  }

  protected async copy(token: string) {
    await navigator.clipboard.writeText(token);
    this.copied.set(true);
  }

  /** Changing your own role or account takes effect at once, so the page has to notice. */
  private async refreshPeople(changed: User) {
    if (changed.id === this.session.person()?.id) location.assign('/');
    else this.users.reload();
  }

  private async send<T>(request: Observable<T>, message: string): Promise<T | false> {
    this.busy.set(true);
    this.problem.set('');
    this.saved.set('');
    try {
      const result = await firstValueFrom(request);
      this.saved.set(message);
      return result;
    } catch (error) {
      this.problem.set(problemOf(error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
