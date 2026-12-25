import { Pipe, type PipeTransform } from '@angular/core';

const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  transform = (cents: number) => format.format(cents / 100);
}
