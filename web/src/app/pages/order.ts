import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MoneyPipe } from '../money.pipe';
import { type OrderDetail, orderStatusName, problemOf } from '../types';

@Component({
  selector: 'app-order',
  imports: [DatePipe, MoneyPipe, RouterLink],
  template: `
    <div class="page">
      <a routerLink="/orders">Back to the orders</a>
      @if (order.error()) {
        <p class="problem" role="alert">{{ problemOf(order.error()) }}</p>
      } @else if (order.hasValue()) {
        @let o = order.value();
        <div class="head">
          <div><h1>Order {{ o.id }}</h1><p>{{ o.customer }}, ordered {{ o.placedAt | date: 'd MMMM y' }}</p></div>
          <p><strong>{{ orderStatusName[o.status] }}</strong></p>
        </div>
        <div class="sheet scroll">
          <table>
            <thead><tr><th>Item</th><th class="right">Quantity</th><th class="right">Price</th><th class="right">Sum</th></tr></thead>
            <tbody>
              @for (item of o.items; track $index) {
                <tr><td>{{ item.name }}</td><td class="right">{{ item.quantity }}</td><td class="right amount">{{ item.priceCents | money }}</td><td class="right amount">{{ item.quantity * item.priceCents | money }}</td></tr>
              }
              <tr><td colspan="3">Total</td><td class="right amount">{{ o.totalCents | money }}</td></tr>
            </tbody>
          </table>
        </div>
        <h2>Refunds</h2>
        @if (o.refunds.length) {
          <div class="sheet scroll">
            <table>
              <thead><tr><th>Date</th><th>Proposal</th><th class="right">Amount</th></tr></thead>
              <tbody>
                @for (r of o.refunds; track r.proposalId) {
                  <tr><td>{{ r.createdAt | date: 'd MMM y, HH:mm' }}</td><td><a [routerLink]="['/proposals', r.proposalId]">Proposal {{ r.proposalId }}</a></td><td class="right amount">{{ r.amountCents | money }}</td></tr>
                }
                <tr><td colspan="2">Left to refund</td><td class="right amount">{{ o.totalCents - o.refundedCents | money }}</td></tr>
              </tbody>
            </table>
          </div>
        } @else { <p class="soft">Nothing has been refunded.</p> }
      }
    </div>
  `,
})
export default class OrderPage {
  readonly id = input.required<string>();
  protected readonly order = httpResource<OrderDetail>(() => `/api/orders/${encodeURIComponent(this.id())}`);
  protected readonly orderStatusName = orderStatusName;
  protected readonly problemOf = problemOf;
}
