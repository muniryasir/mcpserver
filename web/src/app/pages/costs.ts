import { DatePipe, DecimalPipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MoneyPipe } from '../money.pipe';
import { Session } from '../session';
import { type Costs, problemOf } from '../types';

const small = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 4 });

@Component({
  selector: 'app-costs',
  imports: [DatePipe, DecimalPipe, MoneyPipe, RouterLink],
  template: `
    <div class="page">
      <h1>Costs of the agent</h1>
      @if (costs.error()) {
        <p class="problem" role="alert">{{ problemOf(costs.error()) }}</p>
      } @else if (costs.hasValue()) {
        @let c = costs.value();
        @if (c.demo) {
          <p class="demo"><strong>These costs are simulated.</strong> Demo mode uses no AI model, so nothing was paid. The amounts are estimates at the prices of Claude Haiku 5.5.</p>
        }
        <section class="sheet today">
          <p><span class="big">{{ exact(c.todayMicros) }}</span> of {{ c.budgetMicros / 10000 | money }} used today</p>
          <div class="bar" role="meter" aria-label="Budget used today" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="share()"><div [style.width.%]="share()" [class.full]="share() >= 90"></div></div>
          <p class="soft">
            The agent stops before it passes the budget, and starts again on {{ c.resetsAt | date: 'd MMM, HH:mm' }}.
            @if (session.can('ADMIN')) { <a routerLink="/settings">Change the budget</a> }
          </p>
        </section>
        @if (c.days.length) {
          @for (table of tables(); track table.name) {
            <h2>{{ table.name }}</h2>
            <div class="sheet scroll">
              <table>
                <thead><tr><th>{{ table.first }}</th><th class="right">Calls to the model</th><th class="right">Tokens read</th><th class="right">Tokens written</th><th class="right">Cost</th></tr></thead>
                <tbody>
                  @for (row of table.rows; track row.name) {
                    <tr><td>{{ row.name }}</td><td class="right">{{ row.calls | number }}</td><td class="right">{{ row.inputTokens | number }}</td><td class="right">{{ row.outputTokens | number }}</td><td class="right amount">{{ exact(row.costMicros) }}</td></tr>
                  }
                </tbody>
              </table>
            </div>
          }
        } @else { <p class="soft">The agent has not been used in the last 14 days.</p> }
        <p class="soft">{{ c.demo ? 'Estimated' : c.model }} at {{ c.price.input * 100 | money }} per million tokens read and {{ c.price.output * 100 | money }} per million written. Agents that connect from outside pay for their own model and are not counted here.</p>
      }
    </div>
  `,
  styles: `
    .demo { background: var(--wait-tint); color: #4d3100; padding: 0.75rem 1rem; }
    .today { padding: 1.5rem; display: grid; gap: 0.75rem; }
    .big { font-size: 1.9rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    .bar { height: 0.9rem; background: var(--desk); border: 1px solid var(--rule); }
    .bar div { height: 100%; min-width: 2px; background: var(--stamp); }
    .bar .full { background: var(--refuse); }
    td.right { font-variant-numeric: tabular-nums; }
  `,
})
export default class CostsPage {
  protected readonly session = inject(Session);
  protected readonly costs = httpResource<Costs>(() => '/api/agent/costs');
  protected readonly share = computed(() => {
    if (!this.costs.hasValue()) return 0;
    const { todayMicros, budgetMicros } = this.costs.value();
    return budgetMicros ? Math.min(100, Math.round((todayMicros / budgetMicros) * 1000) / 10) : 100;
  });
  protected readonly tables = computed(() => {
    if (!this.costs.hasValue()) return [];
    const { days, people } = this.costs.value();
    const dates = new DatePipe('en-US', 'UTC');
    return [
      { name: 'Last 14 days', first: 'Day (UTC)', rows: days.map((d) => ({ ...d, name: dates.transform(`${d.day}T00:00:00Z`, 'd MMM y')! })) },
      { name: 'By person', first: 'Name', rows: people },
    ];
  });
  protected readonly problemOf = problemOf;
  protected exact = (micros: number) => small.format(micros / 1_000_000);
}
