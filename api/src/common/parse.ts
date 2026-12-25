import { BadRequestException, type PipeTransform } from '@nestjs/common';
import { z } from 'zod';

export class Parse<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown) {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new BadRequestException(
      result.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message));
  }
}

/** Whole numbers that fit the database's id columns. */
export const Id = new Parse(z.coerce.number('Not a valid number').int().positive().max(2_147_483_647));
