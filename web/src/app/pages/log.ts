import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { MoneyPipe } from '../money.pipe';
import { actionName, actorName, type LogCheck, type LogEntry, problemOf } from '../types';

const PAGE = 50;

@Component({
  selector: 'app-log',
  imports: [DatePipe, RouterLink],
  template: `
    <div class="page">
      <div class="head">
        <div class="intro"><h1>Action log</h1><p class="soft">Every step, newest first. Entries cannot be edited, and each one is chained to the one before it.</p></div>
        <button type="button" [disabled]="checking()" (click)="check()">Check the log</button>
      </div>
      <div aria-live="polite">
        @if (result(); as r) {
          @if (r.intact) { <p class="good">All {{ r.entries }} entries are intact. No change was found.<br><small>Code of the newest entry: <code>{{ r.lastHash }}</code>. Keep a copy elsewhere: if the entry with this number ever has another code, the log was rewritten.</small></p> }
          @else { <p class="problem">The log was changed. {{ r.brokenAt ? 'The chain breaks at entry ' + r.brokenAt : 'The entry for the refund of proposal ' + r.missingFor + ' is missing' }}.</p> }
        }
        @if (problem()) { <p class="problem">{{ problem() }}</p> }
      </div>
      @if (entries().length) {
        <div class="sheet scroll">
          <table>
            <thead><tr><th class="right">No.</th><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
            <tbody>
              @for (e of entries(); track e.seq) {
                <tr>
                  <td class="right amount">{{ e.seq }}</td><td class="when">{{ e.at | date: 'd MMM, HH:mm:ss' }}</td><td>{{ actorName(e.actor) }}</td>
                  <td>{{ actionName(e.action) }}</td>
                  <td>@if (e.proposalId) { <a [routerLink]="['/proposals', e.proposalId]">Proposal {{ e.proposalId }}</a> } {{ about(e) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      @if (more()) { <button class="older" type="button" [disabled]="loading()" (click)="load()">Show older entries</button> }
    </div>
  `,
  styles: `
    .intro { display: grid; gap: 0.4rem; max-width: 36rem; }
    .good { background: var(--safety); color: var(--done); padding: 0.75rem 1rem; border-left: 4px solid var(--done); }
    code { overflow-wrap: anywhere; }
    .when { white-space: nowrap; }
    .older { justify-self: start; }
  `,
})
export default class Log {
  protected readonly entries = signal<LogEntry[]>([]);
  protected readonly more = signal(false);
  protected readonly loading = signal(false);
  protected readonly checking = signal(false);
  protected readonly result = signal<LogCheck | null>(null);
  protected readonly problem = signal('');
  protected readonly actionName = actionName;
  protected readonly actorName = actorName;
  private readonly http = inject(HttpClient);
  private readonly money = new MoneyPipe();

  constructor() {
    void this.load();
  }

  protected async load() {
    if (this.loading()) return;
    this.loading.set(true);
    this.problem.set('');
    try {
      const last = this.entries().at(-1)?.seq;
      const page = await firstValueFrom(this.http.get<LogEntry[]>('/api/log', { params: last ? { before: last } : {} }));
      this.entries.update((all) => [...all, ...page]);
      this.more.set(page.length === PAGE && page.at(-1)!.seq > 1);
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async check() {
    this.checking.set(true);
    this.problem.set('');
    this.result.set(null);
    try {
      this.result.set(await firstValueFrom(this.http.get<LogCheck>('/api/log/check')));
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.checking.set(false);
    }
  }

  protected about({ detail }: LogEntry): string {
    const parts: string[] = [];
    if (typeof detail['amountCents'] === 'number') parts.push(this.money.transform(detail['amountCents']));
    if (detail['orderId']) parts.push(`order ${detail['orderId']}`);
    for (const key of ['note', 'name', 'email']) if (typeof detail[key] === 'string') parts.push(detail[key]);
    return parts.join(', ');
  }
}
