#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/79659bcbb05001951aa26c42a61862636dfd06ce82800a0804aec8ede95f4a88/contract';
import endContract from '../../snapshots/79659bcbb05001951aa26c42a61862636dfd06ce82800a0804aec8ede95f4a88/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b4b1b0595973a07183e2fdcbf161e0d667b3e56c4bcdbe051561dd0c0138823a/contract';
import startContract from '../../snapshots/b4b1b0595973a07183e2fdcbf161e0d667b3e56c4bcdbe051561dd0c0138823a/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, sql } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const { sql: db } = postgres({ contract: contractFromJson<End>(endContract) });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_anonymized_807c2b23',
      }),
      this.addColumn({
        schema: 'public',
        table: 'Hold',
        column: col('policySnapshot', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PaymentAttempt',
        column: col('paymentToken', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      // A staff note written after the guest was erased goes before the check that forbids it.
      this.dataTransform(this.endContract, 'clear-erased-cancellation-reason', {
        check: () =>
          db.public.Booking.select('id')
            .where((f, fns) => fns.and(fns.ne(f.anonymizedAt, null), fns.ne(f.cancellationReason, null)))
            .limit(1),
        run: () =>
          db.public.Booking.update({ cancellationReason: null }).where((f, fns) =>
            fns.and(fns.ne(f.anonymizedAt, null), fns.ne(f.cancellationReason, null)),
          ),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Booking',
        constraint: 'booking_anonymized_f2c32bcf',
        expression: sql`"anonymizedAt" IS NULL OR ("guestGivenName" IS NULL AND "guestFamilyName" IS NULL AND "guestGivenNameLatin" IS NULL AND "guestFamilyNameLatin" IS NULL AND "guestEmail" IS NULL AND "guestPhoneE164" IS NULL AND "specialRequests" IS NULL AND "cancellationReason" IS NULL AND NOT "marketingEmailConsent")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PaymentAttempt',
        constraint: 'payment_attempt_token_25efc7ac',
        expression: sql`"paymentToken" IS NULL OR "operation" = 'authorize'`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'PaymentAttempt',
        index: 'PaymentAttempt_status_requestedAt_idx_27ce3e29',
        columns: ['status', 'requestedAt'],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
