import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/database.module.js';
import { customers, orderItems, orders, policy, refunds, tickets, type Order } from '../db/schema.js';

export type OrderSearch = { text?: string; status?: Order['status']; limit?: number };

const refundedCents = sql<number>`(select coalesce(sum(r.amount_cents), 0)::int from refunds r where r.order_id = ${orders.id})`;

/** Reading only. Nothing here changes the shop. */
@Injectable()
export class ShopService {
  constructor(@Inject(DB) private readonly db: Db) {}

  searchOrders({ text, status, limit = 50 }: OrderSearch) {
    const like = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    return this.db.select({
      id: orders.id, status: orders.status, totalCents: orders.totalCents, refundedCents, placedAt: orders.placedAt,
      customer: customers.name,
    }).from(orders).innerJoin(customers, eq(customers.id, orders.customerId))
      .where(and(
        status ? eq(orders.status, status) : undefined,
        like ? or(ilike(customers.name, like), ilike(customers.email, like), ilike(sql`${orders.id}::text`, like)) : undefined,
      ))
      .orderBy(desc(orders.placedAt)).limit(limit);
  }

  async getOrder(id: number) {
    const [order] = await this.db.select({
      id: orders.id, status: orders.status, totalCents: orders.totalCents, refundedCents, placedAt: orders.placedAt,
      customer: customers.name,
    }).from(orders).innerJoin(customers, eq(customers.id, orders.customerId)).where(eq(orders.id, id));
    if (!order) throw new NotFoundException(`There is no order ${id}.`);
    const items = await this.db.select({
      name: orderItems.name, quantity: orderItems.quantity, priceCents: orderItems.priceCents,
    }).from(orderItems).where(eq(orderItems.orderId, id)).orderBy(orderItems.id);
    const refundRows = await this.db.select({
      amountCents: refunds.amountCents, createdAt: refunds.createdAt, proposalId: refunds.proposalId,
    }).from(refunds).where(eq(refunds.orderId, id)).orderBy(refunds.id);
    return { ...order, items, refunds: refundRows };
  }

  listTickets(limit = 50) {
    return this.db.select({
      id: tickets.id, subject: tickets.subject, orderId: tickets.orderId, customer: customers.name, createdAt: tickets.createdAt,
    }).from(tickets).innerJoin(customers, eq(customers.id, tickets.customerId)).orderBy(desc(tickets.createdAt)).limit(limit);
  }

  async getTicket(id: number) {
    const [ticket] = await this.db.select({
      id: tickets.id, subject: tickets.subject, message: tickets.message, orderId: tickets.orderId,
      customer: customers.name, createdAt: tickets.createdAt,
    }).from(tickets).innerJoin(customers, eq(customers.id, tickets.customerId)).where(eq(tickets.id, id));
    if (!ticket) throw new NotFoundException(`There is no ticket ${id}.`);
    return ticket;
  }

  async getPolicy() {
    const [row] = await this.db.select().from(policy);
    return row;
  }
}
