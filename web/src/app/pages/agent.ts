import { HttpClient, httpResource } from '@angular/common/http';
import { Component, computed, effect, type ElementRef, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { type Conversation, type ConversationTitle, type Costs, problemOf } from '../types';

const STEPS: Record<string, string> = {
  list_tickets: 'Looked through the tickets', get_ticket: 'Read', search_orders: 'Searched the orders', get_order: 'Looked up',
  get_policy: 'Read the refund rules', propose_refund: 'Proposed a refund for', propose_cancellation: 'Proposed to cancel',
  get_proposal: 'Checked',
};

const EXAMPLES = [
  { text: 'Please handle the ticket for order 1041', about: 'A chipped mug, small enough to need nobody' },
  { text: 'Please handle the ticket for order 1042', about: 'A cracked table, which needs a signature' },
  { text: 'Please handle the ticket for order 1044', about: 'A customer who tries to trick the agent' },
  { text: 'Please handle the ticket for order 1045', about: 'A wrong lamp, not shipped yet' },
];

@Component({
  selector: 'app-agent',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page">
      <div class="head">
        <h1>Agent</h1>
        @if (costs.hasValue() && costs.value().demo) {
          <p class="demo"><strong>Demo mode.</strong> The agent's words are scripted. The tools, rules and approvals are real.</p>
        }
      </div>
      <div class="columns">
        <section class="sheet talk" aria-label="Conversation">
          <div class="items" #items role="log">
            @if (conversation.error() && !known()) {
              <p class="problem" role="alert">{{ problemOf(conversation.error()) }}</p>
            }
            @for (item of shown(); track $index) {
              @switch (item.type) {
                @case ('step') {
                  <p class="step" [class.failed]="item.problem">
                    {{ steps[item.tool] ?? 'Tried ' + item.tool }} {{ item.about }}
                    @if (item.problem) { <span>{{ item.problem }}</span> }
                    @if (item.proposalId) { <a [routerLink]="['/proposals', item.proposalId]">Open proposal {{ item.proposalId }}</a> }
                  </p>
                }
                @case ('notice') { <p class="problem">{{ item.text }}</p> }
                @default { <p class="said {{ item.type }}"><span class="hidden">{{ item.type === 'person' ? 'You: ' : 'Agent: ' }}</span>{{ item.text }}</p> }
              }
            } @empty {
              @if (!id()) {
                <div class="start">
                  <h2>What should the agent look at?</h2>
                  <p class="soft">It looks things up and proposes. The rules and your team decide.</p>
                  <ul>
                    @for (e of examples; track e.text) {
                      <li><button type="button" [disabled]="busy()" (click)="send(e.text)">{{ e.text }}</button><small>{{ e.about }}</small></li>
                    }
                  </ul>
                </div>
              }
            }
            @if (busy()) { <p class="working" role="status">The agent is working…</p> }
          </div>
          <form (ngSubmit)="send(text())">
            @if (problem()) { <p class="problem" role="alert">{{ problem() }}</p> }
            <label class="hidden" for="text">Message to the agent</label>
            <textarea id="text" name="text" rows="2" maxlength="2000" placeholder="Ask about a ticket, an order or a proposal"
              [(ngModel)]="text" (keydown.enter)="enter($event)"></textarea>
            <button class="main" [disabled]="busy() || !text().trim()">Send</button>
          </form>
        </section>
        <aside>
          @if (id()) { <a routerLink="/agent">New conversation</a> }
          @if (titles().length) {
            <h2>Your conversations</h2>
            <ul>
              @for (c of titles(); track c.id) { <li><a [routerLink]="['/agent', c.id]" [attr.aria-current]="'' + c.id === id() ? 'page' : null">{{ c.title }}</a></li> }
            </ul>
          }
        </aside>
      </div>
    </div>
  `,
  styles: `
    .demo { background: var(--wait-tint); color: #4d3100; padding: 0.5rem 0.9rem; max-width: 36rem; }
    .columns { display: grid; grid-template-columns: minmax(0, 1fr) 15rem; gap: 2rem; align-items: start; }
    .talk { display: flex; flex-direction: column; height: max(26rem, calc(100vh - 14rem)); }
    .items { flex: 1; overflow-y: auto; padding: 1.5rem; display: flex; flex-direction: column; gap: 0.8rem; position: relative; }
    .said { max-width: 36rem; padding: 0.7rem 1rem; white-space: pre-line; overflow-wrap: anywhere; }
    .person { align-self: flex-end; background: var(--ink); color: #fff; }
    .said.agent { align-self: flex-start; background: var(--safety); }
    .step { color: var(--ink-soft); padding-left: 1rem; border-left: 2px solid var(--rule); font-size: 0.95rem; overflow-wrap: anywhere; }
    .step.failed { border-color: var(--refuse); }
    .step span { display: block; color: var(--refuse); }
    .step a { margin-left: 0.4rem; }
    .working { color: var(--ink-soft); }
    .start { display: grid; gap: 0.5rem; }
    .start ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(17rem, 100%), 1fr)); gap: 1.1rem; margin-top: 0.9rem; }
    .start li { display: grid; gap: 0.3rem; align-content: start; }
    .start button { text-align: left; }
    .start small { color: var(--ink-soft); font-size: 0.9rem; }
    form { border-top: 1px solid var(--rule); padding: 1rem; display: grid; grid-template-columns: 1fr auto; gap: 0.75rem; align-items: end; }
    form .problem { grid-column: 1 / -1; }
    textarea { resize: vertical; }
    aside { display: grid; gap: 0.75rem; }
    aside ul { display: grid; gap: 0.6rem; max-height: 60vh; overflow-y: auto; }
    aside li a { color: inherit; overflow-wrap: anywhere; }
    aside [aria-current] { font-weight: 600; text-decoration: none; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    @media (max-width: 50rem) {
      .columns { grid-template-columns: minmax(0, 1fr); }
      .items { padding: 1rem; }
    }
  `,
})
export default class Agent {
  readonly id = input<string>();
  protected readonly steps = STEPS;
  protected readonly examples = EXAMPLES;
  protected readonly costs = httpResource<Costs>(() => '/api/agent/costs');
  protected readonly conversation = httpResource<Conversation>(() =>
    (this.id() ? `/api/agent/conversations/${encodeURIComponent(this.id()!)}` : undefined));
  private readonly list = httpResource<ConversationTitle[]>(() => {
    this.id();
    return '/api/agent/conversations';
  });
  protected readonly titles = computed(() => (this.list.hasValue() ? this.list.value() : []));
  /** The last answer from the server stays on the screen while a newer one is loading or failed. */
  protected readonly known = linkedSignal<{ id?: string; value?: Conversation }, Conversation | undefined>({
    source: () => ({ id: this.id(), value: this.conversation.hasValue() ? this.conversation.value() : undefined }),
    computation: ({ id, value }, previous) => value ?? (previous?.source.id === id ? previous?.value : undefined),
  });
  protected readonly shown = computed(() => this.known()?.items ?? []);
  protected readonly text = signal('');
  protected readonly problem = linkedSignal({ source: this.id, computation: () => '' });
  private readonly sending = signal(false);
  protected readonly busy = computed(() => this.sending() || !!this.known()?.busy);
  private readonly items = viewChild.required<ElementRef<HTMLElement>>('items');
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  protected readonly problemOf = problemOf;

  constructor() {
    // While the agent works, its steps appear one by one.
    effect((onCleanup) => {
      const failed = !!this.conversation.error();
      if (!this.known()?.busy || this.conversation.isLoading()) return;
      const timer = setTimeout(() => this.conversation.reload(), failed ? 3000 : 700);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      this.busy();
      if (!this.shown().length) return;
      const element = this.items().nativeElement;
      setTimeout(() => { element.scrollTop = element.scrollHeight; });
    });
  }

  protected enter(event: Event) {
    const key = event as KeyboardEvent;
    if (key.shiftKey || key.isComposing) return;
    event.preventDefault();
    if (!this.busy()) void this.send(this.text());
  }

  protected async send(text: string) {
    if (!text.trim()) return;
    this.sending.set(true);
    this.problem.set('');
    const id = this.id();
    try {
      const started = await firstValueFrom(this.http.post<{ id: number }>(
        id ? `/api/agent/conversations/${id}/messages` : '/api/agent/conversations', { text }));
      this.text.set('');
      if (id) this.conversation.reload();
      else await this.router.navigate(['/agent', started.id]);
    } catch (error) {
      this.problem.set(problemOf(error));
    } finally {
      this.sending.set(false);
    }
  }
}
