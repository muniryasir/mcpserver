import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Session } from './session';
import { problemOf, roleName } from './types';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <a class="skip" href="#content" (click)="$event.preventDefault(); main.focus()">Skip to the content</a>
    <header>
      <a class="brand" routerLink="/">Countersign</a>
      <nav aria-label="Main">
        <a routerLink="/" routerLinkActive="on" [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page">
          Inbox @if (session.waitingCount(); as count) { <span class="count">{{ count }}<span class="hidden"> waiting</span></span> }
        </a>
        @if (session.can('SUPPORT')) { <a routerLink="/agent" routerLinkActive="on" ariaCurrentWhenActive="page">Agent</a> }
        <a routerLink="/orders" routerLinkActive="on" ariaCurrentWhenActive="page">Orders</a>
        <a routerLink="/log" routerLinkActive="on" ariaCurrentWhenActive="page">Action log</a>
        <a routerLink="/costs" routerLinkActive="on" ariaCurrentWhenActive="page">Costs</a>
        @if (session.can('ADMIN')) { <a routerLink="/settings" routerLinkActive="on" ariaCurrentWhenActive="page">Settings</a> }
      </nav>
      @if (session.person(); as person) {
        <div class="who">
          <a routerLink="/password" title="Change your password">{{ person.name }}<small>{{ roleName[person.role] }}</small></a>
          <button type="button" (click)="leave()">Sign out</button>
        </div>
      }
    </header>
    @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
    <main #main id="content" tabindex="-1"><router-outlet /></main>
  `,
  styles: `
    header { background: var(--ink); color: #fff; display: flex; flex-wrap: wrap; align-items: center; gap: 0 2rem; padding: 0 1.5rem; }
    .brand { font-size: 1.2rem; font-weight: 700; letter-spacing: -0.02em; color: #fff; text-decoration: none; padding: 0.9rem 0; }
    nav { display: flex; flex: 1; gap: 0.25rem; }
    nav a { color: #d5d8ee; text-decoration: none; padding: 1rem 0.8rem calc(1rem - 4px); border-bottom: 4px solid transparent; white-space: nowrap; }
    nav a:hover { color: #fff; }
    nav a.on { color: #fff; border-color: #9fd3c4; }
    header :focus-visible { outline-color: #fff; outline-offset: -3px; }
    .count { background: #ffd98a; color: #3d2a00; font-weight: 700; font-size: 0.85rem; border-radius: 1rem; padding: 0.05rem 0.5rem; margin-left: 0.2rem; }
    .who { display: flex; align-items: center; gap: 1rem; line-height: 1.25; }
    .who a { color: #fff; text-decoration: none; }
    .who a:hover { text-decoration: underline; }
    .who small { display: block; color: #bfc4e2; font-size: 0.85rem; }
    .who button { background: transparent; color: #fff; border-color: #7f83b8; }
    .who button:hover { background: #34346e; }
    main:focus { outline: none; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .skip { position: absolute; left: -99rem; background: #fff; padding: 0.75rem 1rem; z-index: 2; }
    .skip:focus { left: 0.5rem; top: 0.5rem; }
    @media (max-width: 50rem) {
      header { padding: 0 1rem; justify-content: space-between; gap: 0 1rem; }
      nav { order: 3; flex: 1 0 100%; overflow-x: auto; margin: 0 -0.8rem; }
      nav a { padding-top: 0.6rem; padding-bottom: 0.5rem; }
    }
  `,
})
export default class Shell {
  protected readonly session = inject(Session);
  protected readonly roleName = roleName;
  protected readonly problem = signal('');
  private readonly router = inject(Router);

  protected async leave() {
    this.problem.set('');
    try {
      await this.session.signOut();
      await this.router.navigateByUrl('/sign-in');
    } catch (error) {
      this.problem.set(`You are still signed in. ${problemOf(error)}`);
    }
  }
}
