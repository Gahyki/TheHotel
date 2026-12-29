import { expect, it } from 'vitest';
import { sqlStateOf, violatesConstraint } from './errors.ts';

it('matches a constraint by its contract name, with or without the hash suffix Prisma adds', () => {
  const error = {
    kind: 'sql_query',
    sqlState: '23514',
    constraint: 'inventory_day_no_oversell_bd8310e8',
  };
  expect(sqlStateOf(error)).toBe('23514');
  expect(violatesConstraint(error, 'inventory_day_no_oversell')).toBe(true);
  expect(
    violatesConstraint({ constraint: 'inventory_day_no_oversell' }, 'inventory_day_no_oversell'),
  ).toBe(true);
  expect(violatesConstraint(error, 'inventory_day')).toBe(false);
  expect(violatesConstraint(new Error('x'), 'inventory_day_no_oversell')).toBe(false);
  expect(sqlStateOf(null)).toBeNull();
});
