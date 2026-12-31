#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/115dd38d497116fd0a06407e3dc305ff5d0eece6ca644dc59e221e10401e5159/contract';
import startContract from '../../snapshots/115dd38d497116fd0a06407e3dc305ff5d0eece6ca644dc59e221e10401e5159/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/5bef98e733e90b74c044ce760adb2823fa4db9e6e935f683abb3899808ebf8a4/contract';
import endContract from '../../snapshots/5bef98e733e90b74c044ce760adb2823fa4db9e6e935f683abb3899808ebf8a4/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const { sql: db } = postgres({ contract: contractFromJson<End>(endContract) });

// A booking placed before the payment deadline was kept gets the one the defaults give
// (holdMinutes 15 + paymentGraceSeconds 300) from when it was created.

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropDefault({ schema: 'public', table: 'Property', column: 'checkInTime' }),
      this.dropDefault({ schema: 'public', table: 'Property', column: 'checkOutTime' }),
      this.addColumn({
        schema: 'public',
        table: 'Booking',
        column: col('paymentDescription', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Hold',
        column: col('quotedCurrency', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Booking',
        column: col('paymentDeadline', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.dataTransform(this.endContract, 'backfill-Booking-paymentDeadline', {
        backfillsColumn: { schema: 'public', table: 'Booking', column: 'paymentDeadline' },
        check: () =>
          db.public.Booking.select('id')
            .where((f, fns) => fns.eq(f.paymentDeadline, null))
            .limit(1),
        run: () =>
          db.public.Booking.update((f, fns) => ({
            paymentDeadline: fns.raw`${f.createdAt} + interval '20 minutes'`.returns(
              'pg/timestamptz-date@1',
            ),
          })).where((f, fns) => fns.eq(f.paymentDeadline, null)),
      }),
      this.setNotNull({ schema: 'public', table: 'Booking', column: 'paymentDeadline' }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Hold',
        constraint: 'hold_quoted_currency_4f4ac143',
        expression: sql`"quotedCurrency" IS NULL OR "quotedCurrency" ~ '^[A-Z]{3}$'`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
