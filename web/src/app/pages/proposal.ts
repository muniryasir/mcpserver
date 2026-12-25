import { DatePipe } from '@angular/common';
import { HttpClient, httpResource } from '@angular/common/http';
import { Component, computed, type ElementRef, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { MoneyPipe } from '../money.pipe';
import { Session } from '../session';
import {
  actionName, actorName, atLeast, type OrderDetail, orderStatusName, problemOf, type Proposal, type ProposalDetail,
  signerName, statusName, type Ticket,
} from '../types';

/** Drawn as a voucher: what is asked for, who proposed it, and a line where a person signs. */
@Component({
  selector: 'app-proposal',
  imports: [DatePipe, FormsModule, MoneyPipe, RouterLink],
  template: `
    <div class="page">
      <a routerLink="/" class="back">Back to the inbox</a>
      @if (proposal.error()) {
        <p class="problem" role="alert">{{ problemOf(proposal.error()) }}</p>
      } @else if (proposal.hasValue()) {
        @let p = proposal.value();
        <article class="sheet voucher">
          <header>
            <div>
              <h1>{{ p.kind === 'REFUND' ? 'Refund' : p.amountCents ? 'Cancel the order and refund' : 'Cancel the order' }} @if (p.amountCents) { {{ p.amountCents | money }} }</h1>
              <p>to {{ p.customer }}, for <a [routerLink]="['/orders', p.orderId]">order {{ p.orderId }}</a></p>
            </div>
            <p class="status {{ p.status }}">{{ statusName(p) }}</p>
          </header>
          <div class="body">
            <section>
              <h2>Why the agent asks</h2>
              <p class="written">{{ p.reason }}</p>
            </section>
            <section>
              <h2>What the rules say</h2>
              <ul>@for (note of p.notes; track note) { <li>{{ note }}</li> }</ul>
            </section>
          </div>
          <div class="signatures">
            <div>
              <p class="line">{{ p.agent }}</p>
              <p class="soft">Proposed by the agent{{ p.requestedBy ? ', asked by ' + p.requestedBy : '' }}, {{ p.createdAt | date: 'd MMM y, HH:mm' }}</p>
            </div>
            <div>
              <p class="line" [class.open]="p.status === 'PENDING'">
                @if (p.automatic) { No signature needed }
                @else if (p.decidedBy && p.status === 'EXECUTED') { <span class="hand">{{ p.decidedBy }}</span> }
                @else if (p.status !== 'PENDING') { Not signed }
              </p>
              <p class="soft">
                @switch (p.status) {
                  @case ('PENDING') { Needs the signature of {{ signerName(p.requiredRole) }} by {{ p.expiresAt | date: 'd MMM, HH:mm' }} }
                  @case ('EXECUTED') { {{ p.automatic ? 'Allowed by the rules' : 'Approved by ' + p.decidedBy }}, {{ p.decidedAt | date: 'd MMM y, HH:mm' }} }
                  @case ('REJECTED') { Rejected by {{ p.decidedBy }}, {{ p.decidedAt | date: 'd MMM y, HH:mm' }} }
                  @case ('FAILED') { Approved by {{ p.decidedBy }}, but not carried out }
                  @case ('BLOCKED') { Nobody can approve this }
                  @case ('EXPIRED') { Nobody decided in time }
                }
              </p>
            </div>
          </div>
          @if (p.decisionNote) { <p class="note"><strong>Note:</strong> {{ p.decisionNote }}</p> }
          @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
          @if (p.status === 'PENDING') {
            <div class="decide">
              @if (p.needsSomebodyElse && mayReject()) { <p>You asked the agent for this, so somebody else must approve it.</p> }
              @if (!mayApprove() && !mayReject()) {
                <p>You can look at this proposal, but your role does not decide on it.</p>
              } @else if (rejecting()) {
                <form (ngSubmit)="reject()">
                  <label>Why do you reject it? <small>The agent and your team will see this.</small>
                    <textarea #noteBox name="note" rows="2" maxlength="500" [(ngModel)]="note"></textarea>
                  </label>
                  <div class="buttons">
                    <button class="refuse" [disabled]="busy() || !note().trim()">Reject the proposal</button>
                    <button type="button" (click)="stopRejecting()">Keep it waiting</button>
                  </div>
                </form>
              } @else {
                @if (!mayApprove() && !p.needsSomebodyElse) { <p>This is above your limit. It needs the signature of {{ signerName(p.requiredRole) }}.</p> }
                <div class="buttons">
                  @if (mayApprove()) {
                    <button class="main" type="button" [disabled]="busy() || !complete()" (click)="approve(p)">
                      {{ p.kind === 'REFUND' ? 'Approve the refund of' : p.amountCents ? 'Approve and refund' : 'Approve the cancellation' }} @if (p.amountCents) { {{ p.amountCents | money }} }
                    </button>
                  }
                  <button #rejectButton class="refuse" type="button" [disabled]="busy()" (click)="startRejecting()">Reject</button>
                </div>
              }
            </div>
          }
        </article>

        @if (order.error() || ticket.error()) {
          <div class="problem missing" role="alert">
            <p>{{ order.error() ? 'The order' : 'The customer\'s message' }} could not be loaded. You can approve once everything is on the screen.</p>
            <button type="button" (click)="order.reload(); ticket.reload()">Load again</button>
          </div>
        }
        <div class="behind">
          @if (ticket.hasValue()) {
            <section>
              <h2>What the customer wrote</h2>
              <blockquote class="sheet">
                <strong>{{ ticket.value().subject }}</strong>
                <p>{{ ticket.value().message }}</p>
              </blockquote>
            </section>
          }
          @if (order.hasValue()) {
            @let o = order.value();
            <section>
              <h2>Order {{ o.id }}</h2>
              <dl class="sheet">
                @for (item of o.items; track $index) { <div><dt>{{ item.quantity }} × {{ item.name }}</dt><dd class="amount">{{ item.quantity * item.priceCents | money }}</dd></div> }
                <div><dt>Total</dt><dd class="amount">{{ o.totalCents | money }}</dd></div>
                <div><dt>Refunded so far</dt><dd class="amount">{{ o.refundedCents | money }}</dd></div>
                <div><dt>Status</dt><dd>{{ orderStatusName[o.status] }}</dd></div>
                <div><dt>Ordered</dt><dd>{{ o.placedAt | date: 'd MMM y' }}</dd></div>
              </dl>
            </section>
          }
          <section>
            <h2>What happened</h2>
            <ol>
              @for (h of p.history; track h.seq) {
                <li><strong>{{ actionName(h.action) }}</strong> by {{ by(h.actor) }}<br><span class="soft">{{ h.at | date: 'd MMM y, HH:mm:ss' }}</span></li>
              }
            </ol>
          </section>
        </div>
      }
    </div>
  `,
  styles: `
    .missing { display: grid; gap: 0.75rem; justify-items: start; }
    .back { justify-self: start; }
    .voucher { border-color: var(--ink); }
    .voucher > header { background: var(--safety) url('/safety-paper.svg'); padding: 2rem; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem 2rem; border-bottom: 1px solid var(--ink); }
    h1 { font-size: clamp(1.7rem, 4.5vw, 2.6rem); font-variant-numeric: tabular-nums; }
    header p { font-size: 1.1rem; }
    header .status { background: var(--sheet); align-self: start; padding: 0.25rem 0.75rem; border: 1px solid currentColor; font-size: 1rem; white-space: normal; }
    .body { display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem 3rem; padding: 1.75rem 2rem 0.5rem; }
    .body section { display: grid; gap: 0.4rem; align-content: start; }
    .written { overflow-wrap: anywhere; white-space: pre-line; }
    .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem 3rem; padding: 1rem 2rem 1.75rem; }
    .line { border-bottom: 1.5px solid var(--ink); min-height: 4.2rem; display: flex; align-items: end; padding: 0 0.25rem 0.35rem; margin-bottom: 0.4rem; }
    .line.open { border-bottom-style: dashed; }
    .hand { font-family: 'Mr Dafoe', cursive; font-size: 2.6rem; line-height: 1; color: var(--stamp); padding-right: 0.3em; clip-path: inset(-0.5em 0 -0.5em 0); animation: sign 0.7s ease-out; }
    @keyframes sign { from { clip-path: inset(-0.5em 100% -0.5em 0); } }
    @media (prefers-reduced-motion: reduce) { .hand { animation: none; } }
    .note { padding: 0 2rem 1.75rem; }
    .decide { background: #f1f6f5; border-top: 1px solid var(--rule); padding: 1.5rem 2rem; display: grid; gap: 1rem; }
    form { display: grid; gap: 1rem; }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.75rem; }
    .behind { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(19rem, 100%), 1fr)); gap: 2rem; margin-top: 0.75rem; }
    .behind section { display: grid; gap: 0.6rem; align-content: start; min-width: 0; }
    blockquote { margin: 0; padding: 1rem 1.25rem; display: grid; gap: 0.35rem; overflow-wrap: anywhere; }
    dl div { display: flex; justify-content: space-between; gap: 1rem; padding: 0.55rem 1.25rem; }
    dl div + div { border-top: 1px solid var(--rule); }
    ol { display: grid; gap: 0.75rem; overflow-wrap: anywhere; }
    @media (max-width: 42rem) {
      .body, .signatures { grid-template-columns: 1fr; }
      .voucher > header, .decide { padding: 1.25rem; }
      .body, .signatures, .note { padding-left: 1.25rem; padding-right: 1.25rem; }
      .buttons button { flex: 1 0 auto; }
    }
  `,
})
export default class ProposalPage {
  readonly id = input.required<string>();
  protected readonly proposal = httpResource<ProposalDetail>(() => `/api/proposals/${encodeURIComponent(this.id())}`);
  private readonly known = computed(() => (this.proposal.hasValue() ? this.proposal.value() : undefined));
  protected readonly order = httpResource<OrderDetail>(() => (this.known() ? `/api/orders/${this.known()!.orderId}` : undefined));
  protected readonly ticket = httpResource<Ticket>(() => (this.known()?.ticketId ? `/api/tickets/${this.known()!.ticketId}` : undefined));
  protected readonly rejecting = linkedSignal({ source: this.id, computation: () => false });
  protected readonly note = linkedSignal({ source: this.id, computation: () => '' });
  protected readonly problem = linkedSignal({ source: this.id, computation: () => '' });
  protected readonly busy = signal(false);
  private readonly session = inject(Session);
  private readonly http = inject(HttpClient);

  /** Nobody should sign without having seen the order and the customer's message. */
  protected readonly complete = computed(() => this.order.hasValue() && (!this.known()?.ticketId || this.ticket.hasValue()));
  private readonly noteBox = viewChild<ElementRef<HTMLElement>>('noteBox');
  private readonly rejectButton = viewChild<ElementRef<HTMLElement>>('rejectButton');

  protected readonly mayReject = computed(() => this.session.can('SUPPORT'));
  protected readonly mayApprove = computed(() => {
    const [person, needed] = [this.session.person(), this.known()?.requiredRole];
    return !!person && !!needed && !this.known()?.needsSomebodyElse && atLeast(person.role, needed);
  });
  protected readonly statusName = statusName;
  protected readonly signerName = signerName;
  protected readonly orderStatusName = orderStatusName;
  protected readonly actionName = actionName;
  protected readonly by = (actor: string) => actorName(actor).replace(/^(The|Agent) /, (word) => word.toLowerCase());
  protected readonly problemOf = problemOf;

  /** The keyboard focus follows, because the button that had it is gone. */
  protected startRejecting() {
    this.rejecting.set(true);
    setTimeout(() => this.noteBox()?.nativeElement.focus());
  }

  protected stopRejecting() {
    this.rejecting.set(false);
    setTimeout(() => this.rejectButton()?.nativeElement.focus());
  }

  /** Sends the fingerprint of what is on the screen, so nothing else can be approved by it. */
  protected approve(p: Proposal) {
    return this.decide('approve', { fingerprint: p.fingerprint });
  }

  protected reject() {
    return this.decide('reject', { note: this.note() });
  }

  private async decide(action: 'approve' | 'reject', body: object) {
    this.busy.set(true);
    this.problem.set('');
    try {
      await firstValueFrom(this.http.post(`/api/proposals/${this.id()}/${action}`, body));
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.busy.set(false);
      this.proposal.reload();
      this.order.reload();
      this.session.waiting.reload();
    }
  }
}
