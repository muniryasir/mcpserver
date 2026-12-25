import { Controller, Get, Inject, Param, ParseIntPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { Parse } from '../common/parse.js';
import { orderStatus } from '../db/schema.js';
import { ShopService } from './shop.service.js';

const Search = z.object({ text: z.string().trim().max(100).optional(), status: z.enum(orderStatus.enumValues).optional() });

@Controller('api')
export class ShopController {
  constructor(@Inject(ShopService) private readonly shop: ShopService) {}

  @Get('orders')
  orders(@Query(new Parse(Search)) search: z.infer<typeof Search>) {
    return this.shop.searchOrders(search);
  }

  @Get('orders/:id')
  order(@Param('id', ParseIntPipe) id: number) {
    return this.shop.getOrder(id);
  }

  @Get('tickets')
  tickets() {
    return this.shop.listTickets();
  }

  @Get('tickets/:id')
  ticket(@Param('id', ParseIntPipe) id: number) {
    return this.shop.getTicket(id);
  }

  @Get('policy')
  policy() {
    return this.shop.getPolicy();
  }
}
