import { Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Session } from '../session';
import { problemOf } from '../types';

@Component({
  selector: 'app-sign-in',
  imports: [FormsModule],
  template: `
    <main>
      <form class="sheet" (ngSubmit)="submit()">
        <div class="top">
          <h1>Countersign</h1>
          <p>The agent proposes. The rules check. You sign.</p>
        </div>
        <div class="fields">
          <label>Email address <input name="email" type="email" autocomplete="username" required [(ngModel)]="email"></label>
          <label>Password <input name="password" type="password" autocomplete="current-password" required [(ngModel)]="password"></label>
          @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
          <button class="main" [disabled]="busy() || !email() || !password()">{{ busy() ? 'Signing in…' : 'Sign in' }}</button>
        </div>
      </form>
    </main>
  `,
  styles: `
    main { min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; }
    form { width: min(27rem, 100%); }
    .top { background: var(--safety) url('/safety-paper.svg'); padding: 2.5rem 2rem 1.75rem; border-bottom: 1px solid var(--rule); }
    .top h1 { font-size: 2.3rem; }
    .fields { padding: 1.75rem 2rem 2rem; display: grid; gap: 1.1rem; }
  `,
})
export default class SignIn {
  readonly next = input<string>();
  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly problem = signal('');
  protected readonly busy = signal(false);
  private readonly session = inject(Session);
  private readonly router = inject(Router);

  protected async submit() {
    this.busy.set(true);
    this.problem.set('');
    try {
      await this.session.signIn(this.email(), this.password());
      const next = this.next() ?? '/';
      await this.router.navigateByUrl(/^\/(?![/\\])/.test(next) ? next : '/');
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.busy.set(false);
    }
  }
}
