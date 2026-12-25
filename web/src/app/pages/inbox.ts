import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, computed, effect, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MoneyPipe } from '../money.pipe';
import { Session } from '../session';
import { atLeast, problemOf, type Proposal, signerName, type Status, statusName } from '../types';

const VIEWS: { status: Status | 'ALL'; name: string }[] = [
  { status: 'PENDING', name: 'Waiting' }, { status: 'EXECUTED', name: 'Carried out' }, { status: 'REJECTED', name: 'Rejected' },
  { status: 'BLOCKED', name: 'Blocked by the rules' }, { status: 'EXPIRED', name: 'Expired' },
  { status: 'FAILED', name: 'Not carried out' }, { status: 'ALL', name: 'Everything' },
];

@Component({
  selector: 'app-inbox',
  imports: [DatePipe, MoneyPipe, RouterLink],
  template: `
    <div class="page">
      <div class="head">
        <h1>{{ view() === 'PENDING' ? 'Waiting for a decision' : 'Proposals' }}</h1>
        <label class="pick">Show
          <select (change)="show($event)">
            @for (v of views; track v.status) { <option [value]="v.status" [selected]="v.status === view()">{{ v.name }}</option> }
          </select>
        </label>
      </div>
      @if (list.error()) {
        <p class="problem" role="alert">{{ problemOf(list.error()) }}</p>
      } @else if (list.hasValue()) {
        <ul class="sheet">
          @for (p of list.value(); track p.id) {
            <li>
              <a [routerLink]="['/proposals', p.id]">
                <span class="amount">{{ p.amountCents | money }}</span>
                <span class="what">
                  <strong>{{ p.kind === 'REFUND' ? 'Refund' : 'Cancel and refund' }} for {{ p.customer }}</strong>
                  <span class="why">{{ p.reason }}</span>
                </span>
                <span class="state">
                  <span class="status {{ p.status }}">{{ mark(p) }}</span>
                  <small>{{ p.createdAt | date: 'd MMM, HH:mm' }}</small>
                </span>
              </a>
            </li>
          } @empty {
            <li class="empty">
              @if (view() === 'PENDING') {
                <h2>Nothing is waiting</h2>
                <p class="soft">When the agent proposes something the rules cannot settle, it appears here. Choose Everything above to see earlier proposals.</p>
              } @else {
                <h2>No proposals here</h2>
                <p class="soft">Choose another view above.</p>
              }
            </li>
          }
        </ul>
        @if (view() !== 'PENDING' && list.value().length === 100) { <p class="soft">These are the newest 100. Older ones are in the action log.</p> }
      }
    </div>
  `,
  styles: `
    .pick { grid-auto-flow: column; align-items: center; gap: 0.75rem; }
    li + li { border-top: 1px solid var(--rule); }
    li a { display: grid; grid-template-columns: 8.5rem minmax(0, 1fr) auto; gap: 0.25rem 1.5rem; align-items: baseline; padding: 1.1rem 1.5rem; color: inherit; text-decoration: none; }
    li a:hover { background: #f1f6f5; }
    li a:hover strong { text-decoration: underline; text-underline-offset: 3px; }
    li .amount { font-size: 1.35rem; text-align: right; }
    .what { display: grid; }
    strong { font-weight: 600; }
    .why { color: var(--ink-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .state { display: grid; justify-items: end; }
    small { color: var(--ink-soft); font-size: 0.875rem; }
    @media (max-width: 42rem) {
      li a { grid-template-columns: 1fr auto; padding: 1rem; }
      li .amount { text-align: left; }
      .what { grid-column: 1 / -1; grid-row: 2; }
      .why { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    }
  `,
})
export default class Inbox {
  readonly status = input<string>();
  protected readonly views = VIEWS;
  protected readonly problemOf = problemOf;
  protected readonly view = computed(() => VIEWS.find((v) => v.status === this.status())?.status ?? 'PENDING');
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly others = httpResource<Proposal[]>(() => {
    const view = this.view();
    return view === 'PENDING' ? undefined : `/api/proposals${view === 'ALL' ? '' : `?status=${view}`}`;
  });
  private readonly source = computed(() => (this.view() === 'PENDING' ? this.session.waiting : this.others));

  constructor() {
    effect(() => { if (this.view() === 'PENDING') this.session.waiting.reload(); });
  }

  protected get list() {
    return this.source();
  }

  protected show(event: Event) {
    const status = (event.target as HTMLSelectElement).value;
    void this.router.navigate([], { queryParams: { status: status === 'PENDING' ? null : status } });
  }

  protected mark(p: Proposal) {
    if (p.status !== 'PENDING' || !p.requiredRole) return statusName(p);
    const person = this.session.person();
    return person && atLeast(person.role, p.requiredRole) ? 'Needs your decision' : `Needs ${signerName(p.requiredRole)}`;
  }
}
