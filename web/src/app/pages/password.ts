import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Session } from '../session';
import { problemOf } from '../types';

@Component({
  selector: 'app-password',
  imports: [FormsModule],
  template: `
    <div class="page">
      <h1>{{ first() ? 'Choose your own password' : 'Change your password' }}</h1>
      <p class="soft">{{ first() ? 'An admin chose the current one. After this, only you know it.' : 'This signs you out everywhere else.' }}</p>
      <form class="sheet" (ngSubmit)="save()">
        <label>Current password <input name="current" type="password" autocomplete="current-password" required [(ngModel)]="current"></label>
        <label>New password <input name="next" type="password" autocomplete="new-password" required [(ngModel)]="next"><small>At least 12 characters</small></label>
        @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
        <button class="main" [disabled]="busy() || !current() || !next()">Save the password</button>
      </form>
    </div>
  `,
  styles: `form { padding: 1.5rem; display: grid; gap: 1.1rem; max-width: 27rem; } button { justify-self: start; }`,
})
export default class PasswordPage {
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  protected readonly first = computed(() => !!this.session.person()?.mustChangePassword);
  protected readonly current = signal('');
  protected readonly next = signal('');
  protected readonly problem = signal('');
  protected readonly busy = signal(false);

  protected async save() {
    this.busy.set(true);
    this.problem.set('');
    try {
      await this.session.changePassword(this.current(), this.next());
      await this.router.navigateByUrl('/');
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.busy.set(false);
    }
  }
}
