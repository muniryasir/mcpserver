import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MoneyPipe } from '../money.pipe';
import { type Order, orderStatusName, problemOf } from '../types';

@Component({
  selector: 'app-orders',
  imports: [DatePipe, MoneyPipe, RouterLink],
  template: `
    <div class="page">
      <div class="head">
        <h1>Orders</h1>
        <label class="find">Find an order <input type="search" maxlength="100" placeholder="Name, email address or number" [value]="text() ?? ''" (input)="find($event)"></label>
      </div>
      @if (orders.error()) {
        <p class="problem" role="alert">{{ problemOf(orders.error()) }}</p>
      } @else if (shown().length) {
        <div class="sheet scroll">
          <table>
            <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>Ordered</th><th class="right">Total</th><th class="right">Refunded</th></tr></thead>
            <tbody>
              @for (o of shown(); track o.id) {
                <tr>
                  <td><a [routerLink]="['/orders', o.id]">{{ o.id }}</a></td><td>{{ o.customer }}</td>
                  <td>{{ orderStatusName[o.status] }}</td><td>{{ o.placedAt | date: 'd MMM y' }}</td>
                  <td class="right amount">{{ o.totalCents | money }}</td>
                  <td class="right amount">@if (o.refundedCents) { {{ o.refundedCents | money }} } @else { <span class="soft">None</span> }</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      } @else if (!orders.isLoading()) {
        <div class="sheet empty"><h2>No order matches</h2><p class="soft">Try part of the customer's name or the order number.</p></div>
      }
    </div>
  `,
  styles: `.find { width: min(22rem, 100%); }`,
})
export default class Orders {
  readonly text = input<string>();
  protected readonly orders = httpResource<Order[]>(() => ({ url: '/api/orders', params: { text: this.text() ?? '' } }));
  protected readonly shown = computed(() => (this.orders.hasValue() ? this.orders.value() : []));
  protected readonly orderStatusName = orderStatusName;
  protected readonly problemOf = problemOf;
  private readonly router = inject(Router);
  private timer?: ReturnType<typeof setTimeout>;

  protected find(event: Event) {
    const text = (event.target as HTMLInputElement).value.trim() || null;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.router.navigate(['/orders'], { queryParams: { text }, replaceUrl: true }), 250);
  }

  ngOnDestroy() {
    clearTimeout(this.timer);
  }
}
